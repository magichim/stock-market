# Agent Guidelines

## Core Principles

1. **Think first, then code** — Analyze the problem and plan the approach before writing any code.
2. **Reason step by step** — Break work into small steps and make decisions through logical reasoning, one step at a time.
3. **Keep code concise** — Write the simplest code that solves the problem. No unnecessary abstractions, boilerplate, or speculative features.
4. **Keep answers brief** — Respond concisely. No verbose explanations; state only what matters.

## Project

- stock.agisaja.com 서비스. `backend/` FastAPI(uv), `frontend/` Vite + React + TS, `kis/` KIS 게이트웨이(FastAPI, uv — 별도 프로세스).
- 기본 포트: 프론트 `5273`, 백엔드 `8100`, KIS 게이트웨이 `8200` — predict-market(5173·8000·1455)과 겹치지 않게 유지한다.
- `kis/`는 KIS 호출만 한다. DB 적재는 backend 수집기(`backend/app/prices.py`의 `KisProvider`)가 한다. 구조와 실행은 `kis/README.md`.
- 국내 장의 가격 수집·거래 가능 판단(휴장일, 정규장·NXT 시간표, `stocks.nxt_tradable`)은 `KR_MARKET.md`. 이 동작을 바꾸면 함께 고친다.
- 실행 방법은 `README.md`.

## Auth

- 로그인·refresh·로그아웃은 agisaja.com(predict-market)이 처리한다. 이 프로젝트에 자체 로그인, refresh 토큰 처리, 세션 쿠키 발급·삭제를 만들지 않는다. 구조와 이유는 `AUTH.md`.
- 백엔드는 공유 access 쿠키를 `JWT_SECRET`으로 검증만 한다 (`backend/app/auth.py`). 로그인이 필요한 API는 `get_optional_user`를 쓰거나 같은 규칙(만료 + `has_session`이면 401)을 따른다.
- 프론트의 API 호출은 `frontend/src/api.ts`의 `send`를 거친다 (401 시 agisaja.com refresh 후 재시도).
- 상태를 바꾸는 API(POST/PUT/DELETE)를 추가할 때는 CSRF 방어(Origin 검사)를 함께 넣는다.
- `JWT_SECRET` 등 비밀값은 코드·저장소에 넣지 않고 `backend/.env`(git 제외)로만 주입한다.
- 인증 동작을 바꾸면 `AUTH.md`도 함께 고친다.

## DB Schema

- 테이블은 앱 시작 시 `create_all`로 생성된다 — 없는 테이블만 만들고 기존 테이블은 바꾸지 않는다.
- 기존 테이블의 컬럼·인덱스·제약을 바꿀 때는 `backend/app/models.py`와 `backend/app/db.py`의 `SCHEMA_PATCHES`(멱등 SQL)를 함께 고치고, `DB_DESIGN.md`도 갱신한다.

## UI Rules

- **No emoji in UI** — Never use emoji in user-facing UI text or code. Use plain symbols (•, ·, — 등) instead.
- **No loading text** — '불러오는 중…' 같은 로딩 중 텍스트를 화면에 표시하지 않는다. 로딩 중에는 아무것도 렌더링하지 않는다(`null`).
  - 예외: 요청을 보낸 버튼은 끝날 때까지 `disabled`로 막고 라벨을 '매수 중'처럼 'ㅇㅇ 중'으로 바꿔 표시한다.
  - 예외: 메인 주요 지수(`HomeView`)와 종목 상세(`StockDetailView`, SSE `ready` 전·차트 틱을 받기 전)는 첫 응답 전에 글자 없는 스켈레톤(회색 막대)을 보여준다.

## Stock Logos

- 종목 로고는 `frontend/src/assets/stock-logo/{symbol}.svg`. 만들거나 고칠 때는 `LOGO.md`를 따른다 (정사각형 SVG, 모서리는 CSS).
- 미국 상장사 로고는 https://logostream.dev/logos/companies 를 주요 참고로 한다.

## Styles

- 색은 `frontend/src/styles/base.css`의 변수를 쓴다. 메인 컬러 `--main`(#282828), 세컨더리 컬러 `--sub`(#800000)는 로고 'SAJA' 같은 주요 포인트에만 가끔 쓴다.
- 버튼(`.btn`, 헤더·메뉴 버튼, 아이콘 버튼, 버튼 자리 스켈레톤 등)의 모서리는 `border-radius: 4px`로 한다 (8px 쓰지 않음). 둥근 칩·사용자 버튼(`999px`)과 원형(`50%`)은 예외.
- `frontend/src/index.css`는 `@import` 목록만 둔다. 실제 스타일은 `frontend/src/styles/*.css`에 기능·컴포넌트별로 있다 (각 파일 첫 줄 주석에 담당 컴포넌트).
- import 순서가 cascade 순서다. 순서를 바꾸거나, 뒤 파일이 덮어쓰는 규칙을 앞 파일로 옮기지 않는다.
- 새 기능은 새 파일을 만들고 관련 파일 뒤에 `@import`를 추가한다. 반응형 `@media`도 같은 파일 안, 해당 규칙 뒤에 둔다.

## Workflow

- Understand the requirement fully before touching code.
- When multiple approaches exist, briefly weigh them and pick one — don't implement all.
- Prefer editing existing code over adding new files.
- Verify changes work before declaring them done (`npm run build` for frontend).
- 브라우저 자동화(Claude in Chrome 등)로 화면을 열어 확인하는 테스트는 요청이 있을 때만 한다. 기본 검증은 빌드 등 로컬 명령까지이고, 화면 확인이 필요해 보이면 제안만 한다.
