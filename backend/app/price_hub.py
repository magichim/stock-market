"""종목 상세 실시간 갱신(SSE) 중계 — 워커마다 Redis 구독 연결 1개로, 지금 이 워커에서 보고 있는 종목 채널만 구독한다.

    수집기 ──PUBLISH stock:prices:{종목코드}──▶ Redis ──▶ 워커의 PriceHub (구독 연결 1개)
                                                          └─▶ 그 종목을 보는 SSE 연결들(Watcher)

- 구독·해제는 백그라운드 작업 하나(_run)만 한다. "보고 있는 종목"(watchers)과 Redis 구독 상태를 매 순회 맞춘다.
  처음 보는 사람이 오면 구독하고, 마지막 사람이 나가면 해제한다.
- 구독이 Redis에서 확인되면 그 종목의 연결들에 ready를 보낸다. 브라우저는 ready마다 상세·틱을 다시 받는다 —
  pub/sub은 저장하지 않으므로, 구독 전·끊긴 동안 지나간 회차를 이렇게 메운다.
- 재연결은 직접 한다. redis-py의 자동 재시도·재구독은 끊긴 사실을 숨겨 놓친 회차를 알 수 없게 하므로 끈다
  (retry 0). 끊김은 ① 명령·읽기 예외 ② PING에 PONG이 늦음(서버 멈춤 등 반쯤 열린 연결) ③ 구독 확인이 늦음으로 판단한다.
  끊기면 구독 객체를 버리고 새로 만들어, 보고 있는 종목을 모두 다시 구독한다 (확인되면 ready).
- 연결마다 최신 값 하나만 둔다 (Watcher) — 느린 연결이 쌓이지 않고 다른 연결에 영향이 없다. 가격은 최신 값만 의미가 있다.
"""

import asyncio
import logging

import redis.asyncio as aioredis
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff

log = logging.getLogger(__name__)

CHANNEL_PREFIX = "stock:prices:"  # 종목별 채널 — 수집기(prices.publish_prices)가 발행한다

POLL_SECONDS = 0.5  # 메시지를 기다리는 한 번의 시간 — 구독·해제 반영과 끊김 판단이 이 간격으로 돈다
PING_EVERY = 10  # 이 간격으로 PING을 보낸다
PONG_TIMEOUT = 5  # PING 뒤 이 시간 안에 PONG이 없으면 끊긴 것으로 본다
SUBSCRIBE_TIMEOUT = 5  # 구독·해제 확인이 이 시간 안에 없으면 끊긴 것으로 본다
CONNECT_TIMEOUT = 5  # 연결·초기 인사(handshake) 최대 시간 — 서버가 멈춰 TCP만 받아 주면 시간 제한 없이 기다리게 되므로
CLOSE_TIMEOUT = 2  # 끊긴 연결을 닫을 때 기다리는 최대 시간
BACKOFF = (1, 2, 5, 10)  # 다시 연결 간격(초) — 마지막 값을 계속 쓴다


def channel(symbol: str) -> str:
    return CHANNEL_PREFIX + symbol


class Watcher:
    """SSE 연결 하나 — 최신 값 하나와 ready 표시만 둔다 (밀린 값은 새 값으로 덮어쓴다)."""

    def __init__(self, symbol: str):
        self.symbol = symbol
        self.event = asyncio.Event()
        self._ready = False
        self._data: str | None = None

    def push_ready(self) -> None:
        self._ready = True
        self.event.set()

    def push(self, data: str) -> None:
        self._data = data
        self.event.set()

    def take(self) -> tuple[bool, str | None]:
        """(ready 여부, 최신 값)을 꺼내고 비운다."""
        ready, data = self._ready, self._data
        self._ready, self._data = False, None
        self.event.clear()
        return ready, data


class PriceHub:
    def __init__(self, redis_url: str):
        # 자동 재시도 끔 — 끊김이 예외로 드러나야 재구독·ready로 놓친 회차를 메울 수 있다
        self._client = aioredis.from_url(redis_url, retry=Retry(NoBackoff(), 0), socket_connect_timeout=5)
        self._watchers: dict[str, set[Watcher]] = {}
        # 지금 연결에서 구독이 확인된 종목 — 연결이 바뀌면 비운다
        self._confirmed: set[str] = set()
        # 응답을 기다리는 구독·해제 {종목: [남은 응답 수, 마지막 명령이 구독인지, 처음 보낸 시각]}
        # Redis는 응답을 보낸 순서대로 주므로 남은 수가 0이 되면 서버 상태 = 마지막 명령이다
        self._inflight: dict[str, list] = {}
        self._task: asyncio.Task | None = None
        self.connected = False

    def start(self) -> None:
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        await self._client.aclose()

    # --- SSE 연결 쪽 ---

    def watch(self, symbol: str) -> Watcher:
        watcher = Watcher(symbol)
        self._watchers.setdefault(symbol, set()).add(watcher)
        # 이미 구독이 확인된 종목이면 바로 ready (아니면 구독이 확인될 때 보낸다)
        if symbol in self._confirmed and symbol not in self._inflight:
            watcher.push_ready()
        return watcher

    def unwatch(self, watcher: Watcher) -> None:
        watchers = self._watchers.get(watcher.symbol)
        if watchers is None:
            return
        watchers.discard(watcher)
        if not watchers:
            del self._watchers[watcher.symbol]  # 해제는 _run이 다음 순회에 한다

    def watcher_count(self) -> int:
        return sum(len(w) for w in self._watchers.values())

    # --- 구독 연결 (백그라운드 작업 하나) ---

    async def _run(self) -> None:
        failures = 0
        loop = asyncio.get_running_loop()
        while True:
            pubsub = self._client.pubsub()
            self._confirmed.clear()
            self._inflight.clear()
            try:
                await asyncio.wait_for(pubsub.connect(), CONNECT_TIMEOUT)
                await pubsub.ping()  # 연결이 실제로 응답하는지 — PONG 확인은 아래 순회에서
                ping_at, waiting_pong = loop.time(), True
                if failures:
                    log.info("price hub: Redis 다시 연결됨 — 보고 있는 %d종목을 다시 구독한다", len(self._watchers))
                self.connected = True
                while True:
                    await self._sync(pubsub, loop.time())
                    now = loop.time()
                    if waiting_pong and now - ping_at > PONG_TIMEOUT:
                        raise ConnectionError("PONG 응답 없음")
                    if any(now - sent > SUBSCRIBE_TIMEOUT for _, _, sent in self._inflight.values()):
                        raise ConnectionError("구독 확인 응답 없음")
                    if not waiting_pong and now - ping_at >= PING_EVERY:
                        await pubsub.ping()
                        ping_at, waiting_pong = now, True
                    message = await pubsub.get_message(timeout=POLL_SECONDS)
                    if message is None:
                        continue
                    if message["type"] == "pong":
                        waiting_pong = False
                        if failures:
                            failures = 0  # PONG까지 받아야 복구로 본다 (연결만 되고 응답이 없는 경우를 빼려고)
                    else:
                        self._handle(message)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # 연결 끊김·응답 없음 — 구독 객체를 버리고 다시 연결한다
                delay = BACKOFF[min(failures, len(BACKOFF) - 1)]
                failures += 1
                reason = f"{type(e).__name__}: {e}" if str(e) else type(e).__name__
                log.warning("price hub: Redis 구독 연결 끊김 (%s) — %g초 뒤 다시 연결 (%d번째)", reason, delay, failures)
            finally:
                self.connected = False
                self._confirmed.clear()
                self._inflight.clear()
                try:
                    await asyncio.wait_for(pubsub.aclose(), CLOSE_TIMEOUT)
                except Exception:
                    pass  # 이미 끊긴 연결 — 닫기 실패는 무시한다
            await asyncio.sleep(delay)

    async def _sync(self, pubsub, now: float) -> None:
        """보고 있는 종목과 구독 상태를 맞춘다 — 응답을 기다리는 명령이 있으면 그 마지막 명령을 기준으로."""
        wanted = {s for s, w in self._watchers.items() if w}
        subscribed = {s for s, (_, sub, _) in self._inflight.items() if sub} | {
            s for s in self._confirmed if s not in self._inflight
        }
        to_subscribe, to_unsubscribe = sorted(wanted - subscribed), sorted(subscribed - wanted)
        if to_subscribe:
            await pubsub.subscribe(*(channel(s) for s in to_subscribe))
        if to_unsubscribe:
            await pubsub.unsubscribe(*(channel(s) for s in to_unsubscribe))
        for symbols, is_subscribe in ((to_subscribe, True), (to_unsubscribe, False)):
            for s in symbols:
                self._confirmed.discard(s)
                entry = self._inflight.get(s)
                if entry:
                    entry[0] += 1
                    entry[1] = is_subscribe
                else:
                    self._inflight[s] = [1, is_subscribe, now]

    def _handle(self, message: dict) -> None:
        kind = message["type"]
        name = message["channel"]
        name = name.decode() if isinstance(name, bytes) else name
        if not name or not name.startswith(CHANNEL_PREFIX):
            return
        symbol = name[len(CHANNEL_PREFIX):]
        if kind == "message":
            data = message["data"]
            data = data.decode() if isinstance(data, bytes) else data
            for watcher in self._watchers.get(symbol, ()):
                watcher.push(data)
        elif kind in ("subscribe", "unsubscribe"):
            entry = self._inflight.get(symbol)
            if not entry:
                return
            entry[0] -= 1
            if entry[0] > 0:
                return
            del self._inflight[symbol]
            if entry[1]:  # 서버에서 구독이 확인됐다 — 이후 발행은 빠짐없이 온다
                self._confirmed.add(symbol)
                for watcher in self._watchers.get(symbol, ()):
                    watcher.push_ready()
