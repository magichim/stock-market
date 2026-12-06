import asyncio
import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import func, or_, select

from ..auth import CurrentUser, require_user
from ..db import SessionLocal
from ..market import is_tradable, kr_market_status, kr_session, now_kst
from ..models import PriceTick, Stock
from ..prices import provider
from ..seed import MARKET_COUNTRY
from ..stock_view import close_price, stock_json
from ..trading import QUOTE_HOLD_SECONDS, QUOTE_ORDER_SECONDS, quote_key

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/stocks")

# 목록 페이지 — 화면은 50개씩 '더보기'로 늘린다
Offset = Query(0, ge=0)
Limit = Query(50, ge=1, le=500)
# 상세 실시간 갱신(SSE) — 메시지가 없을 때 이 간격으로 주석 줄을 보내 프록시(nginx 기본 60초)가 연결을 끊지 않게 한다
HEARTBEAT_SECONDS = 20
# 차트 틱 최대 개수 — 넘으면 처음·끝을 포함해 고른 간격으로 골라 낸다 (수집 주기를 줄이거나 days를 키워도 응답이 커지지 않게)
MAX_TICKS = 500
# 주문 확인용 실시간 가격 — 같은 종목은 이 시간 동안 받은 값을 함께 써서 동시에 누른 사람이 많아도 KIS를 한 번만 부른다
QUOTE_CACHE_SECONDS = 2


@router.get("/domestic")
async def domestic_stocks(
    group: Literal["kospi", "kosdaq", "etf"] | None = None, offset: int = Offset, limit: int = Limit
) -> dict:
    """국내 종목(KRW) 목록. group — kospi·kosdaq은 그 시장의 개별 종목(ETF 제외), etf는 ETF. 없으면 전부."""
    if group == "etf":
        filters = [Stock.currency == "KRW", Stock.kind == "etf"]
    elif group:
        filters = [Stock.currency == "KRW", Stock.kind == "stock", Stock.market == group.upper()]
    else:
        filters = [Stock.currency == "KRW"]
    return await list_stocks(filters, offset, limit)


@router.get("/overseas")
async def overseas_stocks(
    group: Literal["stock", "etf"] | None = None, offset: int = Offset, limit: int = Limit
) -> dict:
    """해외 종목(KRW 외 통화) 목록. group — stock(개별 종목) | etf. 없으면 전부."""
    return await list_stocks([Stock.currency != "KRW", *([Stock.kind == group] if group else [])], offset, limit)


async def list_stocks(filters: list, offset: int, limit: int) -> dict:
    """등록된 순(시드 목록 순서 display_order, 같으면 종목코드). has_more — 다음 페이지가 있는지."""
    async with SessionLocal() as session:
        rows = (
            await session.execute(
                select(Stock, close_price())
                .where(Stock.is_active, ~Stock.unavailable, *filters)
                .order_by(Stock.display_order, Stock.symbol)
                .offset(offset)
                .limit(limit + 1)
            )
        ).all()
        now = now_kst()
        kr = await kr_session(now)
        return {
            "session": kr,  # 국내 장 구간 — regular | nxt | null(닫힘)
            "has_more": len(rows) > limit,
            "stocks": [stock_json(s, close, now, kr) for s, close in rows[:limit]],
        }


@router.get("/search")
async def search(q: str = Query(min_length=1, max_length=50), limit: int = Query(10, ge=1, le=30)) -> list[dict]:
    """종목 검색 — 종목코드 앞부분 또는 이름 일부. 코드 완전 일치 → 이름 앞부분 일치 → 표시 순서."""
    q = q.strip()
    if not q:
        return []
    like = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    async with SessionLocal() as session:
        stocks = await session.scalars(
            select(Stock)
            .where(
                Stock.is_active,
                ~Stock.unavailable,
                or_(Stock.symbol.ilike(f"{like}%", escape="\\"), Stock.name.ilike(f"%{like}%", escape="\\")),
            )
            .order_by(
                func.upper(Stock.symbol) != q.upper(),
                ~Stock.name.ilike(f"{like}%", escape="\\"),
                Stock.display_order,
                Stock.symbol,
            )
            .limit(limit)
        )
        return [
            {
                "symbol": s.symbol,
                "name": s.name,
                "market": s.market,
                "kind": s.kind,
                "currency": s.currency,
                "price": float(s.last_price) if s.last_price is not None else None,
            }
            for s in stocks
        ]


@router.get("/{symbol}/ticks")
async def ticks(
    symbol: str, hours: int = Query(24, ge=1, le=24 * 30), days: int | None = Query(None, ge=1, le=30)
) -> list[dict]:
    """차트용 가격 시계열. days가 있으면 틱이 있는 최근 days개 날짜(KST) 전체 — 주말·휴장 뒤에도 비지 않는다.
    없으면 지금부터 최근 hours시간. MAX_TICKS개를 넘으면 고른 간격으로 줄인다."""
    kst_date = func.date(func.timezone("Asia/Seoul", PriceTick.collected_at))
    async with SessionLocal() as session:
        stock_id = await session.scalar(select(Stock.id).where(Stock.symbol == symbol))
        if stock_id is None:
            raise HTTPException(404, "종목을 찾을 수 없습니다.")
        if days:
            dates = (
                select(kst_date.label("d")).where(PriceTick.stock_id == stock_id).distinct()
                .order_by(kst_date.desc()).limit(days).subquery()
            )
            cond = kst_date >= select(func.min(dates.c.d)).scalar_subquery()
        else:
            cond = PriceTick.collected_at >= datetime.now(timezone.utc) - timedelta(hours=hours)
        rows = (
            await session.execute(
                select(PriceTick.collected_at, PriceTick.price)
                .where(PriceTick.stock_id == stock_id, cond)
                .order_by(PriceTick.collected_at)
            )
        ).all()
    if len(rows) > MAX_TICKS:
        # 처음·끝을 포함해 고른 간격으로 MAX_TICKS개 — 마지막(최신 가격)이 빠지지 않는다
        rows = [rows[round(i * (len(rows) - 1) / (MAX_TICKS - 1))] for i in range(MAX_TICKS)]
    return [{"t": t, "price": float(p)} for t, p in rows]


@router.get("/{symbol}/stream")
async def stream(symbol: str, request: Request) -> StreamingResponse:
    """종목 상세 실시간 갱신(SSE). 공개 API — 인증을 쓰지 않으므로 access 만료(401)와 무관하다.

    - data: 수집 회차마다 이 종목의 값 (상세 API와 같은 모양)
    - event: ready — 이 종목 채널 구독이 Redis에서 확인됐다(처음 연결·Redis 재연결 뒤). 브라우저는 상세·틱을 다시 받아 놓친 회차를 메운다
    - 주석(: ping) — 메시지가 없을 때 HEARTBEAT_SECONDS마다, 프록시가 연결을 끊지 않게

    Redis 구독은 워커마다 하나(price_hub.PriceHub)이고, 이 연결은 그 워커의 중계에 등록만 한다.
    """
    hub = request.app.state.price_hub

    async def events():
        watcher = hub.watch(symbol)
        try:
            yield ": connected\n\n"  # 바로 한 줄 보내 프록시(vite dev 등)가 응답 헤더를 붙잡아 두지 않게
            while True:
                try:
                    await asyncio.wait_for(watcher.event.wait(), HEARTBEAT_SECONDS)
                except TimeoutError:
                    yield ": ping\n\n"
                    continue
                ready, data = watcher.take()
                if data:
                    yield f"data: {data}\n\n"
                if ready:
                    yield "event: ready\ndata: \n\n"
        finally:
            hub.unwatch(watcher)  # 브라우저가 떠나면 Starlette가 이 생성기를 취소한다

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},  # nginx가 버퍼링하지 않고 바로 흘려보낸다
    )


@router.get("/{symbol}/quote")
async def quote(symbol: str, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    """주문 확인용 실시간 가격 — 매수·매도를 누른 순간 KIS(게이트웨이)에서 받는다. 화면 가격은 수집 회차 값이라 이 값과 다를 수 있다.

    받은 가격은 사용자·종목별로 QUOTE_HOLD_SECONDS(35초) 동안 Redis에 두고, 그 안에 들어온 주문(POST /api/trades)을 이 가격으로 체결한다.
    화면에는 valid_seconds = QUOTE_ORDER_SECONDS(30초)로 알린다.
    KIS 호출을 아끼려 로그인 사용자만, 주문할 수 있는 시간에만 받고, 같은 종목은 QUOTE_CACHE_SECONDS 동안 받은 값을 함께 쓴다.
    수집 값(last_price·price_ticks)은 바꾸지 않는다.
    """
    async with SessionLocal() as session:
        stock = await session.scalar(select(Stock).where(Stock.symbol == symbol, Stock.is_active))
    if stock is None:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    now = now_kst()
    if not is_tradable(stock, now, await kr_session(now)):
        raise HTTPException(409, "지금은 주문할 수 없습니다.")
    redis = request.app.state.redis
    latest_key = f"stock:quote:latest:{symbol}"
    if not (value := await redis.get(latest_key)):
        try:
            prices, _ = await provider.fetch([stock])
        except httpx.HTTPError as e:
            log.warning("quote %s: %s", symbol, e)
            prices = {}
        if symbol not in prices:
            raise HTTPException(503, "실시간 가격을 받지 못했습니다. 잠시 후 다시 시도해 주세요.")
        # 체결 금액(가격 × 수량)이 DB에 저장되는 가격(NUMERIC(14,2))과 맞게 0.01 단위로 맞춘다
        value = f"{prices[symbol].quantize(Decimal('0.01'))}|{datetime.now(timezone.utc).isoformat()}"
        await redis.set(latest_key, value, ex=QUOTE_CACHE_SECONDS)
    await redis.set(quote_key(user.id, symbol), value, ex=QUOTE_HOLD_SECONDS)
    price, at = value.split("|")
    return {"symbol": symbol, "price": float(price), "quoted_at": at, "valid_seconds": QUOTE_ORDER_SECONDS}


# /domestic·/overseas·/search 뒤에 둔다 — 경로가 겹치면 앞에 선언된 라우트가 먼저 잡는다
@router.get("/{symbol}")
async def stock(symbol: str) -> dict:
    """종목 상세 — 목록 한 줄과 같은 값. 거래정지·조회 불가로 꺼진 종목도 상태를 보여 주려고 돌려준다
    (목록·검색에서는 빠진다). 사람이 직접 끈 종목(is_active=false, 거래정지·조회 불가 아님)만 404."""
    async with SessionLocal() as session:
        row = (
            await session.execute(
                select(Stock, close_price()).where(
                    Stock.symbol == symbol, Stock.is_active | Stock.trading_halted | Stock.unavailable
                )
            )
        ).first()
    if row is None:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    now = now_kst()
    body = stock_json(*row, now, await kr_session(now))
    # 국내 종목은 장 상태(프리·정규·애프터·마감·휴장)와 다음 변경 시각 — 화면이 그 시각에 다시 받아 표시를 바꾼다
    body["market_status"] = await kr_market_status(now) if MARKET_COUNTRY[row[0].market] == "KR" else None
    return body
