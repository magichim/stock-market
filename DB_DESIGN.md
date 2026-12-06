# DB 설계 — 주식 모의 거래 (PostgreSQL 17)

SERVICE_PLAN.md를 구체화한 스키마. 정해진 주기마다 증권거래소 API로 지정 종목의 현재가를 적재하고, 사용자는 그 가격으로 가상 자금을 매수·매도한다. 오더북(호가 매칭)이 없어 주문은 **주문 직전에 확인한 실시간 가격으로 즉시 전량 체결**된다 (아래 "체결 규칙"). 인센티브는 수익률과 리더보드(실시간 / 월간 / 연간 / 이벤트)다.

```
[predict-market API]                 [stock_market DB — 이 서비스 전용]
GET /api/internal/users ··첫 1회·····▶ users (stock 프로필 — 이후 이 서비스가 관리)
                                          │ user_id (FK, ON DELETE CASCADE)
                                        accounts ──┬── holdings ──▶ stocks ◀── price_ticks
                                          ▲     ├── trades ─────▶   ▲            ▲
                                          │     │                   └─ tick_id ─┘
                                          │     ├── account_balances ──▶ fx_rates ◀── stocks.currency
                                          │     ├── exchanges ─────────▶ fx_rates
                                          │     └── equity_snapshots
                                        events (이벤트 계좌)

users ──user_id (FK, ON DELETE CASCADE)──▶ watchlists ──▶ stocks   (관심 종목 — 계좌와 무관, 사용자 단위)
```

## 통화 — 시장 통화로 거래, 평가는 KRW

- 종목은 상장 시장의 통화로 거래한다 (`stocks.currency`: KOSPI·KOSDAQ → KRW, NASDAQ·NYSE → USD). 가격·평단·체결 금액·실현손익은 모두 그 종목 통화다.
- 현금은 통화별로 따로 둔다 (`account_balances`). 종목은 **그 종목 통화의 현금으로만** 사고, 매도 대금도 그 통화로 들어온다. 다른 통화가 필요하면 먼저 환전한다 (`exchanges`).
- **기준 통화는 KRW** — 시작 자금(`initial_cash`), 평가액, 수익률, 스냅샷은 모두 KRW 환산이다. 환율(`fx_rates.rate`)은 1 통화 단위당 KRW이고 KRW는 1로 고정.
- 따라서 수익률에는 주가 변동과 환율 변동이 함께 반영된다.

## 0. predict-market과의 관계 — 인증은 predict-market, 프로필은 이 서비스

- 데이터는 **이 서비스 전용 DB**(`stock_market`, `DATABASE_URL`)에 둔다. predict-market DB에는 접속하지 않는다.
- 계정은 predict-market이 소유한다. 로그인은 agisaja.com이 처리하고 이 서비스는 access JWT의 `sub`(= predict-market `users.id`)만 신뢰한다 (AUTH.md). `users.id`는 이 id를 그대로 쓰고(predict-market DB로의 FK는 없다), `accounts.user_id`·`watchlists.user_id`는 `users.id`를 참조한다 (`ON DELETE CASCADE` — 탈퇴 정리는 `users` 행만 지우면 계좌·보유·거래·잔액·스냅샷·관심 종목이 함께 지워진다).
- 프로필(닉네임·아바타)은 이 서비스의 `users`에 따로 둔다 (아래 "6. 사용자"). 처음 필요할 때 predict-market 내부 API `GET /api/internal/users?ids=1,2,3`(서버 간 Bearer 토큰, AUTH.md "서버 간 내부 API")으로 받은 값으로 한 번 채우고, 그 뒤로는 이 DB만 읽는다. 응답: `{id, username, display_name, avatar_url, animal, ranked}` (`animal`은 쓰지 않는다).
  - `ranked=false`(봇·게스트·admin)는 리더보드에서 뺀다 — 제외 기준은 predict-market이 정하고, 하루 한 번 배치가 `users.ranked`에 맞춘다.
- 일 배치(`users.sync_users`, 장 마감 후 하루 한 번): 계좌·관심 종목·프로필이 있는 id를 같은 API로 조회해
  - `ranked`를 갱신하고 프로필이 없는 사용자는 채운다. 이미 있는 프로필 값(닉네임·아바타)은 덮어쓰지 않는다.
  - 응답에 없는 id(탈퇴, 게스트 병합)는 프로필·계좌·관심 종목을 지운다 (보유·거래·스냅샷은 계좌 CASCADE). 그 전까지 리더보드는 predict-market에 없는 사용자를 뺀다. API 설정이 잘못돼 절반 넘게 없어 보이면 아무것도 바꾸지 않고 경고만 남긴다.

테이블 생성은 predict-market과 같이 앱 시작 시 `create_all`(멱등)로 한다 — 없는 테이블만 만든다. 기존 테이블의 컬럼·인덱스·제약 변경은 `app/db.py`의 `SCHEMA_PATCHES`에 멱등 SQL로 덧붙여 시작 시 함께 적용한다. DB가 없으면 그 전에 같은 계정으로 `CREATE DATABASE`를 실행한다 (`db.ensure_database`, 계정에 CREATEDB 권한 필요). 운영처럼 앱 계정에 CREATEDB를 주지 않는 환경은 DB를 미리 만들어 둔다 (`createdb -O dev stock_market`).

## ENUM 대신 CHECK

거래 방향은 `'buy' | 'sell'` 두 값뿐이라 Postgres ENUM 타입 대신 `VARCHAR + CHECK`로 둔다 (값 추가가 쉽다).

## 1. 종목과 가격

### stocks

가격을 수집하는 종목 목록("특정 기업 리스트"). 시드(`app/seed.py`)로 넣고 `is_active`로 수집 대상을 켜고 끈다 (국내 종목은 04:00 상태 갱신이 거래정지·상장폐지·조회 불가면 자동으로 끄고, 거래정지가 풀리면 다시 켠다 — `KR_MARKET.md`). `last_price`/`last_price_at`은 수집기가 매 틱마다 갱신하는 **최신가 캐시**로, 체결가·평가액 계산이 매번 `price_ticks`를 뒤지지 않게 한다. 등락률 기준인 전 거래일 종가는 `stock_closes`에 있다.

```sql
CREATE TABLE stocks (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    symbol        VARCHAR(12)  NOT NULL UNIQUE,   -- 거래소 종목코드 (예: 005930)
    name          VARCHAR(100) NOT NULL,          -- 삼성전자
    market        VARCHAR(10)  NOT NULL,          -- KOSPI | KOSDAQ | NASDAQ | NYSE
    kind          VARCHAR(10)  NOT NULL DEFAULT 'stock' CHECK (kind IN ('stock', 'etf')),  -- 개별 종목 | ETF (시드에서 지정)
    nxt_tradable  BOOLEAN      NOT NULL DEFAULT FALSE,  -- NXT 거래 종목 — 수집기가 하루 한 번 갱신 (KR_MARKET.md)
    trading_halted BOOLEAN     NOT NULL DEFAULT FALSE,  -- 국내 거래정지 — 정지되면 is_active=false, 풀리면 다시 true. 수집기가 하루 한 번 갱신 (KR_MARKET.md)
    unavailable   BOOLEAN      NOT NULL DEFAULT FALSE,  -- KIS에서 조회되지 않는 종목 — 수집·갱신·목록에서 계속 뺀다. 되살릴 때는 직접 false로
    currency      VARCHAR(3)   NOT NULL DEFAULT 'KRW',  -- 거래 통화 (시드: 시장 → 통화)
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    display_order SMALLINT     NOT NULL DEFAULT 0,
    last_price    NUMERIC(14,2),                  -- 최신가, 종목 통화 (수집기 갱신)
    last_price_at TIMESTAMPTZ,                    -- 최신가 수집 시각
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
-- 구분별 목록: GET /api/stocks/domestic?group=kospi|kosdaq|etf (KOSPI·KOSDAQ은 kind='stock', ETF는 kind='etf'), /overseas?group=stock|etf
-- 정렬은 등록된 순(display_order → symbol, 인덱스로 처리). offset·limit(기본 50)으로 끊고 has_more를 준다
CREATE INDEX idx_stocks_group ON stocks (currency, kind, market, display_order, symbol) WHERE is_active;
```

### price_ticks

수집기가 주기(`PRICE_INTERVAL_SECONDS`, 기본 1시간)마다 적재하는 append-only 시계열. 차트의 원천이며, 각 체결이 어떤 가격으로 이뤄졌는지 `trades.tick_id`로 추적한다.

```sql
CREATE TABLE price_ticks (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stock_id     BIGINT        NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    price        NUMERIC(14,2) NOT NULL CHECK (price > 0),
    collected_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
    UNIQUE (stock_id, collected_at)   -- (stock_id, collected_at) 인덱스 겸용: 종목별 기간 조회
);
```

규모: 종목 30개 × 7틱/일(1시간 주기) × 250거래일 ≈ 연 5만 행. 주기를 1분으로 줄이면 연 300만 행 수준. 장기 차트가 필요해지면 일봉 집계 테이블을 추가한다.

### stock_closes

국내 종목의 날짜별 종가. 수집 주기와 별개로 개장일 15:30:00(KST)에 한 번 조회해 넣는다. 15:30이 수집 회차와 겹치면 따로 조회하지 않고 그 회차 값을 넣는다. 다음 개장일 첫 수집 때 KIS가 주는 전일 확정 종가로 그 행을 바로잡는다 — 없으면 넣고 다르면 바꾼다 (`KR_MARKET.md`). 종목 목록의 등락률은 최신가가 찍힌 날보다 앞선 마지막 행과 비교한다 — 행이 없으면 등락률을 표시하지 않는다. 해외 종목은 기록하지 않는다.

```sql
CREATE TABLE stock_closes (
    stock_id   BIGINT        NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    close_date DATE          NOT NULL,            -- KST 날짜
    price      NUMERIC(14,2) NOT NULL CHECK (price > 0),
    PRIMARY KEY (stock_id, close_date)
);
```

### fx_rates

통화별 **최신 환율 캐시** (`stocks.last_price`와 같은 역할). 수집기가 가격 수집 주기마다 KRW를 뺀 통화를 갱신하고, 환전·평가액 계산이 이 값을 쓴다. KRW 행(rate 1)은 `SCHEMA_PATCHES`, 나머지 통화 행은 시드(`seed.CURRENCIES`)가 넣는다. 환전 시점의 환율은 `exchanges.rate`에 남으므로 환율 이력 테이블은 두지 않는다.

```sql
CREATE TABLE fx_rates (
    currency VARCHAR(3)    PRIMARY KEY,          -- ISO 4217 (KRW, USD)
    rate     NUMERIC(14,4) CHECK (rate > 0),     -- 1 통화 단위 = rate KRW. KRW는 1
    rate_at  TIMESTAMPTZ                          -- 수집 시각 (KRW는 NULL)
);
```

## 2. 이벤트

### events

이벤트 대회. 참가자는 이벤트 전용 계좌(`accounts.event_id`)를 받아 같은 시작 자금으로 기간 안에서만 거래하고, 이벤트 리더보드는 이 계좌들의 수익률로 매긴다. 기간은 KST 날짜 단위 — 시작일 장 시작부터 종료일 장 마감까지 거래할 수 있고, 최종 순위는 종료일 마감 스냅샷으로 확정된다.

```sql
CREATE TABLE events (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug         VARCHAR(40)   NOT NULL UNIQUE,
    title        VARCHAR(100)  NOT NULL,
    description  TEXT          NOT NULL DEFAULT '',
    initial_cash NUMERIC(18,2) NOT NULL CHECK (initial_cash > 0),
    start_date   DATE          NOT NULL,   -- KST
    end_date     DATE          NOT NULL,   -- KST (포함)
    published    BOOLEAN       NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CHECK (start_date <= end_date)
);
```

## 3. 계좌와 거래

### accounts

사용자 × (기본 | 이벤트)당 1개. `event_id IS NULL`이 기본 계좌로, 월간·연간·실시간 리더보드 대상이다. 계좌는 첫 매수·환전 때 만들어지고 같은 트랜잭션에서 KRW 잔액(`initial_cash`)을 넣는다 — 그 전 조회는 "시작 자금만 있는 빈 계좌"로 응답한다. 추가 입금은 없으므로 수익률은 항상 `평가액 / 기준 평가액 − 1`로 구할 수 있다. 현금은 `account_balances`에 통화별로 있다.

```sql
CREATE TABLE accounts (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      BIGINT        NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- = predict-market users.id
    event_id     BIGINT        REFERENCES events(id) ON DELETE CASCADE,
    initial_cash NUMERIC(18,2) NOT NULL,              -- 생성 시점 시작 자금, KRW (설정·이벤트 값 복사)
    created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (user_id, event_id)
);
```

기존 DB의 `accounts.cash`는 `SCHEMA_PATCHES`가 `account_balances`(KRW)로 옮긴 뒤 `legacy_cash`(NULL 허용)로 이름만 바꿔 남긴다. 모든 환경에 반영되면 컬럼과 패치를 지운다.

### account_balances

계좌 × 통화별 현금. 잔액이 0이 돼도 행은 지우지 않는다.

```sql
CREATE TABLE account_balances (
    account_id BIGINT        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    currency   VARCHAR(3)    NOT NULL REFERENCES fx_rates(currency),
    amount     NUMERIC(18,2) NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (account_id, currency)
);
```

### exchanges

append-only 환전 내역. 주문과 같이 그 시점 최신 환율로 즉시 체결된다. `rate`는 `from` 1단위당 `to` 수량(`fx_rates.rate(from) / fx_rates.rate(to)`), 받는 금액은 0.01 단위 내림. 수수료·스프레드는 아직 없다.

```sql
CREATE TABLE exchanges (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id    BIGINT        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    from_currency VARCHAR(3)    NOT NULL REFERENCES fx_rates(currency),
    to_currency   VARCHAR(3)    NOT NULL REFERENCES fx_rates(currency),
    from_amount   NUMERIC(18,2) NOT NULL CHECK (from_amount > 0),
    to_amount     NUMERIC(18,2) NOT NULL CHECK (to_amount > 0),
    rate          NUMERIC(18,8) NOT NULL,
    executed_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CHECK (from_currency <> to_currency)
);

CREATE INDEX idx_exchanges_account_time ON exchanges (account_id, executed_at DESC);
```

### holdings

계좌 × 종목당 현재 보유. 수량이 0이 되면 행을 삭제한다. `avg_price`는 종목 통화의 이동평균 매입가 — 매수 시 `(기존수량×평단 + 매수수량×체결가) / 새 수량`으로 갱신하고 매도 시에는 바뀌지 않는다. 공매도는 없다(보유 수량까지만 매도).

```sql
CREATE TABLE holdings (
    account_id BIGINT        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    stock_id   BIGINT        NOT NULL REFERENCES stocks(id),
    quantity   BIGINT        NOT NULL CHECK (quantity > 0),
    avg_price  NUMERIC(16,4) NOT NULL,
    updated_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, stock_id)
);
```

### trades

append-only 체결 내역. 주문 = 체결이라 주문 테이블이 따로 없다. 금액 컬럼은 모두 종목 통화(`stocks.currency`)다. `price`는 주문 직전에 확인한 실시간 가격(quote), `tick_id`는 체결 직전 수집 틱(화면에 보이던 가격과 비교용). 매도는 `realized_pnl = (체결가 − 평단) × 수량`을 기록한다.

```sql
CREATE TABLE trades (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id   BIGINT        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    stock_id     BIGINT        NOT NULL REFERENCES stocks(id),
    tick_id      BIGINT        REFERENCES price_ticks(id),
    side         VARCHAR(4)    NOT NULL CHECK (side IN ('buy', 'sell')),
    quantity     BIGINT        NOT NULL CHECK (quantity > 0),
    price        NUMERIC(14,2) NOT NULL,
    amount       NUMERIC(18,2) NOT NULL,     -- price × quantity
    realized_pnl NUMERIC(18,2),              -- sell만
    executed_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE INDEX idx_trades_account_time ON trades (account_id, executed_at DESC);
```

#### 체결 규칙

1. 그 종목을 거래할 수 있는 시간이고(국내 종목은 개장일의 정규장 09:00–15:30, NXT 거래 종목은 NXT 프리·애프터마켓 포함 — `KR_MARKET.md`. 해외 종목은 KST 평일 09:00–15:30), 사용자가 직전에 확인한 실시간 가격(quote)이 있을 때만 그 가격으로 체결한다. 이벤트 계좌는 이벤트 기간 안에서만.
   - 확인: 매수·매도를 누르면 `GET /api/stocks/{symbol}/quote`가 KIS에서 가격을 받아 사용자·종목별로 Redis(`stock:quote:user:…`, 35초)에 두고, 화면은 그 가격을 수집 회차 가격과 비교해 보여 준다. 화면은 30초를 세고 0초가 되면 주문 버튼을 막는다 — 서버의 5초 여유는 응답·주문 요청이 오가는 시간.
   - 주문: `POST /api/trades`는 그 값으로만 체결하고(클라이언트가 보낸 가격은 받지 않는다), 체결되면 지운다. 없거나 만료됐으면 409 — 수집 회차 사이의 지난 가격으로 사고파는 것을 막는다.
   - 한 번도 수집되지 않은 종목(`last_price` 없음)은 평가액을 계산할 수 없어 받지 않는다.
2. 한 트랜잭션에서 계좌 행을 `SELECT ... FOR UPDATE`로 잠근 뒤 종목 통화 잔액·보유 수량을 확인하고 `account_balances`, `holdings`, `trades`를 함께 갱신한다 — 동시 주문·환전으로 잔액이 음수가 되거나 초과 매도되지 않는다 (`amount >= 0`, `quantity > 0` CHECK가 최종 방어선).
3. 환전도 같은 계좌 잠금 아래에서 두 통화 잔액과 `exchanges`를 함께 갱신한다. KST 평일 09:00–15:30(휴장일 미반영)과 이벤트 기간 안에서만 되고, KRW가 아닌 통화는 환율이 신선할 때(`rate_at`이 수집 주기 × 3 이내)만 체결한다.
4. 수수료·세금은 아직 없다. 필요해지면 `trades.fee` 컬럼을 추가하고 현금 차감에 반영한다.

## 4. 평가액 스냅샷과 리더보드

### equity_snapshots

장 마감 후(15:30 이후 첫 수집 루프) 모든 계좌의 KRW 평가액(`Σ 통화별 현금 × 환율 + Σ 보유수량 × 최신가 × 종목 통화 환율`)을 날짜별로 적재한다. 월간·연간·이벤트 수익률의 기준점이며, 내 자산 추이 차트의 원천이다. 같은 날 다시 찍으면 덮어쓴다.

```sql
CREATE TABLE equity_snapshots (
    account_id    BIGINT        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    snapshot_date DATE          NOT NULL,   -- KST 거래일
    total_value   NUMERIC(18,2) NOT NULL,   -- KRW 환산
    PRIMARY KEY (account_id, snapshot_date)
);
```

### 리더보드 계산

모두 KRW 기준 **수익률** 순위다. 평가액 `V`는 진행 중인 구간이면 최신가 기준 현재 평가액, 끝난 구간이면 구간 안 마지막 스냅샷.

| 리더보드 | 대상 계좌 | 기준 평가액 | 수익률 |
| --- | --- | --- | --- |
| 실시간 | 기본 계좌 | `initial_cash` | `V / initial_cash − 1` (누적) |
| 월간 / 연간 | 기본 계좌, 구간 끝 전에 거래가 있었던 계좌 | 구간 시작 전 마지막 스냅샷, 없으면(구간 중 가입) `initial_cash` | `V / 기준 − 1` |
| 이벤트 | 그 이벤트 계좌 | `initial_cash` (이벤트 시작 자금) | `V / initial_cash − 1`, 종료 후에는 종료일까지의 마지막 스냅샷으로 고정 |

실시간 리더보드는 매 수집 직후 계산해 **Redis 정렬 집합**에 넣고 조회는 Redis에서 읽는다. 월간·연간·이벤트는 요청 시 SQL로 계산한다.

## 5. 관심 종목

### watchlists

사용자별 관심 종목. 계좌(기본·이벤트)와 무관하게 사용자 단위로 둔다. 종목 목록 화면의 정사각형 토글이 `PUT`·`DELETE /api/watchlist/{symbol}`로 넣고 빼며, `GET /api/watchlist`가 추가한 순서대로 종목 코드를 준다. 탈퇴 사용자는 `sync_users`가 `users` 행을 지우면 FK(`ON DELETE CASCADE`)로 함께 지워진다. 새 테이블이라 `create_all`이 만든다 (`SCHEMA_PATCHES` 불필요).

```sql
CREATE TABLE watchlists (
    user_id    BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- = predict-market users.id
    stock_id   BIGINT      NOT NULL REFERENCES stocks(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, stock_id)
);
```

## 6. 사용자

### users

stock 프로필. `id`는 predict-market `users.id`. 행은 처음 필요할 때 만든다 — 로그인 후 `GET /api/me`, 리더보드에 처음 오를 때, 일 배치 (`users.ensure_users`). 그때 predict-market 값을 기본값으로 복사하고, 이후 프로필 값은 이 서비스가 관리한다 — 프로필 화면(`/profile`)에서 닉네임(`PATCH /api/me/profile`, 2–20자·중복 허용), 아이디(`PATCH /api/me/username`, 영문 소문자·숫자·_ 3–20자, 대소문자 무시 중복 불가 — 바꿀 때만 검사하므로 나중에 처음 채워지는 사용자의 predict-market 아이디와는 겹칠 수 있다. agisaja.com 로그인 아이디는 바뀌지 않는다)와 아바타(`PUT`·`DELETE /api/me/avatar`)를 바꾼다.

아바타 파일은 `MEDIA_DIR/avatars/{user_id}-{임의 문자열}.{png|jpg|webp}`(기본 `backend/media`, git 제외)에 두고 `GET /api/avatars/{파일}`로 낸다. 형식은 파일 앞부분(매직 바이트)으로 판별해 PNG·JPEG·WebP만 받고, 업로드는 256KB까지다(브라우저가 256px 정사각형 JPEG로 줄여 올린다). 바꾸거나 지우면 이전 파일을 지운다. 처음 채울 때 predict-market 아바타가 `PREDICT_SITE_URL`·`INTERNAL_PREDICT_API_URL` 주소의 파일이면 받아 저장하고(2MB까지), 받지 못하면 predict-market의 전체 URL을 그대로 저장한다 (`avatars.import_avatar`). predict-market 조회가 실패하면 행을 만들지 않고 다음 요청에서 다시 채운다 (`/api/me`는 JWT의 id·username으로, 리더보드는 이름 없이 응답). 새 테이블이라 `create_all`이 만든다 (`SCHEMA_PATCHES` 불필요).

`accounts`·`watchlists`는 `user_id`로 이 테이블을 참조한다 (FK, `ON DELETE CASCADE`). 그래서 계좌·관심 종목을 만들기 전에 `users` 행이 있어야 한다 — 첫 매수·환전·관심 종목 추가에서 `users.require_user_row`가 보장하고(처음 보는 사용자면 predict-market 정보로 채우고, 채우지 못하면 503), 보통은 화면을 열 때 `/api/me`가 이미 채워 둔다. 기존 DB에는 `db.USER_FK_PATCHES`가 FK를 붙인다 — `users` 행이 빠진 사용자(테이블이 생기기 전 거래하고 그 뒤 로그인하지 않은 사용자)가 남아 있으면 건너뛰고 경고를 남기며, 하루 한 번 `users.sync_users`가 빈 행을 채우거나(predict-market에 있으면) 정리한(없으면) 직후 다시 실행해 그날 적용된다.

```sql
CREATE TABLE users (
    id           BIGINT      PRIMARY KEY,           -- predict-market users.id (FK 없음)
    username     TEXT        NOT NULL,              -- 첫 로그인 시 predict-market 값, 이후 프로필에서 변경
    display_name TEXT,                              -- 닉네임 — 첫 로그인 시 predict-market 값, 이후 프로필 화면에서 변경
    avatar_url   TEXT,                              -- /api/avatars/{파일}(이 서버) 또는 predict-market 전체 URL(가져오기 실패 시). NULL이면 닉네임 첫 글자
    ranked       BOOLEAN     NOT NULL DEFAULT TRUE, -- 리더보드 포함 여부 — predict-market 기준, 일 배치가 갱신
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

## Redis (테이블 없음)

predict-market과 같은 Redis를 쓰므로 키는 모두 `stock:` 접두어를 붙인다.

| 키 | 타입 | 용도 |
| --- | --- | --- |
| `stock:lb:realtime` | ZSET | 실시간 리더보드. member = user_id, score = 누적 수익률. 수집 직후 임시 키에 만들어 `RENAME`으로 원자 교체 |
| `stock:prices:{종목코드}` | pub/sub 채널 (종목별) | 종목 상세 실시간 갱신(SSE). 수집 회차마다 수집기가 종목마다 상세 API와 같은 값을 발행한다 (`prices.publish_prices`). 워커마다 구독 연결 1개(`price_hub.PriceHub`)로 지금 보고 있는 종목 채널만 구독해 SSE 연결들에 나눠 준다. 저장되지 않는다 (`redis-nginx.md`) |
| `stock:quote:latest:{종목코드}` | STRING (EX 2초) | 주문 확인용 실시간 가격 `"{가격}\|{받은 시각 ISO}"` (`GET /api/stocks/{symbol}/quote`). 같은 종목을 2초 안에 다시 물으면 KIS를 부르지 않고 이 값을 준다 |
| `stock:quote:user:{user_id}:{종목코드}` | STRING (EX 35초) | 그 사용자가 확인한 가격 (값은 위와 같다). `POST /api/trades`가 이 가격으로 체결하고 지운다. 없으면 주문 거부 |
| `stock:lock:collect` | STRING (NX, EX 주기−1초) | 워커가 여러 개여도(uvicorn `--workers 2`) 한 주기에 한 워커만 가격을 수집 |
| `stock:lock:purge:{YYYY-MM-DD}` | STRING (NX, EX 2일) | 사용자 동기화(`ranked`)·탈퇴 정리를 하루 한 번만 (실패 시 키 삭제 후 재시도) |
| `stock:lock:snapshot:{YYYY-MM-DD}` | STRING (NX, EX 2일) | 장 마감 스냅샷을 하루 한 번만 (실패 시 키 삭제 후 재시도) |
| `stock:lock:close:{YYYY-MM-DD}` | STRING (NX, EX 2일) | 국내 종목 종가(`stock_closes`) 기록(15:30:00)을 하루 한 번만. 15:30이 수집 회차와 겹치면 수집 루프가 기록에 성공한 뒤 설정하고, 없으면 그날 다음 회차가 다시 기록한다 |
| `stock:lock:nxt:{YYYY-MM-DD}` | STRING (NX, EX 2일) | NXT 거래 종목 여부(`stocks.nxt_tradable`)·거래정지 여부(`stocks.trading_halted`) 갱신을 하루 한 번만 (실패 시 키 삭제 후 재시도) |

## 설계 결정 요약

| 결정 | 이유 |
| --- | --- |
| 데이터는 전용 DB, predict-market DB에는 접속하지 않음 | 부하·백업·복구·스키마 변경을 predict-market과 독립. 가격 틱이 쌓여도 predict-market에 영향 없음 |
| 인증은 predict-market, 프로필은 이 서비스 `users` (첫 로그인 때 predict-market 값으로 채움) | `/api/me`·리더보드가 요청마다 predict-market을 부르지 않는다 (속도·장애 격리). 계정·제외 기준(`ranked`)·탈퇴는 predict-market이 정하고 일 배치로 맞춘다 |
| `accounts`·`watchlists.user_id` → `users` FK + 일 배치 정리 | predict-market DB로는 FK를 걸 수 없어 이 서비스의 `users`를 기준으로 삼는다. 탈퇴는 일 배치가 `users` 행을 지우면 CASCADE로 정리되고, 정리 전까지는 표시 단계에서 탈퇴 사용자를 거른다 |
| 오더북·주문 테이블 없음, `trades`만 | 주문은 확인한 실시간 가격으로 즉시 전량 체결 — 주문 = 체결 |
| `stocks.last_price` 캐시 | 체결·평가액·리더보드 계산을 종목 수만큼의 조인으로 끝낸다 |
| 금액·가격 `NUMERIC` | 부동소수 오차 없이 현금·평단 계산 |
| 통화별 현금(`account_balances`) + 환전(`exchanges`) | 종목은 시장 통화로 거래하고, 통화 간 이동은 환전으로만 — 환율 변동 손익이 실제처럼 생긴다 |
| 기준 통화 KRW, `fx_rates`는 최신값만 | 시작 자금·수익률·리더보드를 한 통화로 비교. 환전 시점 환율은 `exchanges.rate`에 남는다 |
| 이벤트는 전용 계좌 | 같은 시작 자금·같은 기간으로 공정 비교. 기본 계좌 성과와 섞이지 않음 |
| 일별 `equity_snapshots` | 추가 입금이 없어 기간 수익률 = 평가액 비율. 기간 시작 평가액만 있으면 월간·연간·이벤트를 모두 계산 |
| 실시간 리더보드는 Redis ZSET | 가격이 바뀔 때(수집 주기)만 순위가 바뀌므로 그때 한 번 계산하고 조회는 메모리에서 |
