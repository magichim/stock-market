# stock-market

stock.agisaja.com — 로그인은 agisaja.com(predict-market)과 공유한다. 구조와 설정은 [AUTH.md](AUTH.md) 참고.

주식 모의 거래 — 기획은 [SERVICE_PLAN.md](SERVICE_PLAN.md), 스키마는 [DB_DESIGN.md](DB_DESIGN.md).

```
backend/app/
  main.py         앱·lifespan (stock 스키마 create_all, 종목 시드, 가격 수집기 시작), CSRF 검사
  prices.py       가격 수집기 — 장중 주기 수집(Redis 락으로 워커 하나만), 장 마감 후 탈퇴 정리·평가액 스냅샷, 가격 공급자
  trading.py      계좌 조회·시장가 체결 (오더북 없음, 확인한 실시간 가격으로 즉시 전량 체결)
  leaderboard.py  수익률 순위 — 실시간(Redis ZSET) / 월간 / 연간 / 이벤트
  users.py        predict-market 프로필 조회(내부 API)·탈퇴 사용자 계좌 정리
  routers/        /api/indices(주요 지수 — Yahoo Finance), /api/stocks, /api/account, /api/trades, /api/events, /api/leaderboard, /api/watchlist
frontend/src/     종목(주문) · 내 계좌 · 리더보드 탭
kis/              KIS 게이트웨이 — 한국투자증권 Open API 샘플을 HTTP로 구동 (포트 8200, kis/README.md)
```

데이터는 전용 DB(`stock_market`)에 두고, 다른 사용자의 프로필은 predict-market 내부 API로 조회한다 (AUTH.md "서버 간 내부 API"). Redis는 predict-market과 같이 써도 된다 (키 접두어 `stock:`).

DB와 테이블은 백엔드 시작 시 만들어진다. DB 생성에는 `dev`에 CREATEDB 권한이 필요하다 (superuser로 한 번: `psql -d postgres -c "ALTER ROLE dev CREATEDB;"`). 권한을 주지 않으려면 DB를 미리 만들어 둔다: `createdb -O dev stock_market`.

## 실행 (로컬)

predict-market(프론트 5173, 백엔드 8000)이 먼저 떠 있어야 로그인할 수 있다.

```bash
# 백엔드 — localhost:8100
cd backend
cp .env.example .env   # JWT_SECRET·INTERNAL_API_TOKEN을 predict-market과 같게, 로컬은 ACCESS_COOKIE=at, INTERNAL_PREDICT_API_URL=http://localhost:8000
uv run uvicorn app.main:app --port 8100 --reload --log-config log.json

# 프론트 — localhost:5273 (/api는 8100으로 프록시)
cd frontend
npm install
npm run dev
```

```bash
# KIS 게이트웨이 — localhost:8200 (실 시세를 쓸 때만. backend/.env에 PRICE_PROVIDER=kis, 수집 국가는 PRICE_COUNTRIES=KR,US)
cd kis
cp .env.example .env   # KIS 앱키·시크릿
./server.sh vendor && ./server.sh dev
```

predict-market `backend/.env`에 `TRUSTED_ORIGINS=http://localhost:5273`을 추가한다. 소셜 로그인 후 이 앱으로 돌아오는 데 필요하고, CORS를 운영과 같은 조건으로 맞춘다 (로컬 refresh·로그아웃은 vite dev 서버가 CORS 헤더를 채워 이 값 없이도 동작한다).

브라우저에서 `http://localhost:5273`으로 접속한다 (`127.0.0.1` 말고 `localhost`).

## 운영

nginx가 모든 요청을 백엔드(8100)로 넘긴다. `frontend/dist`가 있으면 백엔드가 `/api/*`는 API로, 빌드 파일은 그대로, 나머지 경로는 `index.html`로 응답한다 (`backend/app/main.py`). dist가 있는지는 백엔드 시작 시점에 확인하므로 **첫 배포**는 빌드 후 백엔드를 시작(재시작)한다.

```bash
cd frontend && npm ci && npm run build:deploy
cd ../backend && ./server.sh restart   # 첫 배포·백엔드 변경 때만. start|dev|stop|restart|status|log, PORT 기본 8100
```

종목 상세의 실시간 갱신은 SSE(`GET /api/stocks/{symbol}/stream`)다. 응답에 `X-Accel-Buffering: no`를 붙여 nginx가 버퍼링하지 않고, 메시지가 없을 때 20초마다 주석 줄을 보내 nginx 기본 `proxy_read_timeout`(60초)에 끊기지 않는다. Redis 구독은 워커마다 연결 하나(`backend/app/price_hub.py`)로 지금 보고 있는 종목 채널만 받는다. Redis 사용 방식·재연결과 nginx 점검 항목은 `redis-nginx.md`.

`build:deploy`는 서비스 중인 dist를 건드리지 않고 `dist-next`에 빌드한 뒤 폴더 이름만 바꿔 교체한다. 백엔드는 요청마다 `frontend/dist`에서 파일을 읽으므로 프론트만 바뀐 배포는 재시작이 필요 없다.

- 빌드가 실패하면 기존 dist가 그대로 남는다.
- 이전 빌드의 해시 파일 중 최근 7일 안의 것(`assets/` 바로 아래)을 새 빌드에 옮겨 둔다 — 배포 전에 연 페이지가 옛 해시 파일을 요청해도 404가 나지 않게. 같은 이름은 덮어쓰지 않고(`cp -n`), 수정 시각을 유지해(`-p`) 7일이 지나면 빠진다.
- 종목 로고(`assets/stock-logo/`, 고정 이름)는 새 빌드에 항상 들어 있어 옮기지 않는다.

`server.sh`는 `uv run uvicorn app.main:app --port 8100 --workers 2 --log-config log.json`를 백그라운드로 띄우고 pid·로그를 `backend/.run/`에 둔다.
