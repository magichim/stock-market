// 로그인·refresh·로그아웃은 agisaja.com이 처리한다 (AUTH.md). 이 앱은 공유된 access 쿠키로 자기 API만 호출한다
export const AUTH_ORIGIN = import.meta.env.VITE_AUTH_ORIGIN || 'https://agisaja.com'

// display_name·avatar_url은 stock 프로필 — 첫 로그인 때 predict-market 값으로 채우고 이후 프로필 화면에서 바꾼다. 비어 있거나 채우지 못하면 null
export interface User {
  id: number
  username: string
  display_name: string | null
  avatar_url: string | null
}

// has_session 표시 쿠키(.agisaja.com)로 로그인 여부만 안다 — 토큰 쿠키는 HttpOnly라 읽을 수 없다
export const hasSession = () => document.cookie.split('; ').some((c) => c.startsWith('has_session='))

// 상태 코드를 담은 오류 — 로그인 상태는 401일 때만 푼다
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// access 만료 시 agisaja.com에서 재발급 — 동시에 여러 요청이 401을 받아도 refresh는 한 번만.
// 결과: true = 갱신됨 또는 세션 만료(agisaja.com이 쿠키를 지움), false = 네트워크 오류·5xx라 세션 상태를 알 수 없음
let refreshing: Promise<boolean> | null = null
function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${AUTH_ORIGIN}/api/auth/refresh`, { method: 'POST', credentials: 'include' })
    .then((res) => res.ok || res.status === 401)
    .catch(() => false)
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

// 401이면 refresh 후 한 번 더 보낸다. refresh가 실패하면 agisaja.com이 세션 쿠키를 지우므로 재시도는 비로그인으로 처리된다.
// refresh 자체가 실패하면(네트워크 오류·5xx) 만료된 access로 재시도해 401 → 로그아웃 처리되므로, 401이 아닌 오류로 던져 로그인 상태를 유지한다
async function send(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, init)
  if (res.status !== 401 || !hasSession()) return res
  if (!(await refreshSession())) throw new ApiError(503, '일시적인 오류로 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.')
  return fetch(path, init)
}

export async function fetchMe(): Promise<User | null> {
  const res = await send('/api/me')
  if (!res.ok) throw new ApiError(res.status, `/api/me ${res.status}`)
  return (await res.json()).user
}

// 국내 장 구간 — 정규장 / NXT 프리·애프터마켓 / 닫힘
export type MarketSession = 'regular' | 'nxt' | null

// 국내 장 상태 (종목 상세) — 프리마켓 08:00–08:50, 공백 08:50–09:00, 정규장 09:00–15:30, 애프터마켓 15:30–20:00, 마감, 휴장일.
// next_change_at은 다음 구간이 바뀌는 시각(UTC ISO) — 화면은 그때 상세를 다시 받는다. 장 시간 검사를 끄면(개발) null
export interface MarketStatus {
  phase: 'pre' | 'gap' | 'regular' | 'after' | 'closed' | 'holiday'
  next_change_at: string | null
}

export interface Stock {
  symbol: string
  name: string
  market: string
  kind: 'stock' | 'etf'
  currency: string
  price: number | null
  close_price: number | null // 전 거래일 종가 — 없으면 등락률을 표시하지 않는다
  price_at: string | null
  tradable: boolean // 지금 주문할 수 있는지 (휴장일·장 구간·NXT 거래 여부 반영)
  nxt_tradable: boolean // NXT(프리·애프터마켓) 거래 종목 — 국내만 의미가 있다
  trading_halted: boolean // 거래정지 — 주문 불가
  unavailable: boolean // 시세를 조회할 수 없는 종목 — 가격이 갱신되지 않는다
  market_status?: MarketStatus | null // 국내 장 상태 — 종목 상세·실시간 갱신에만 있다 (해외 종목은 null)
}

// 가격·평가액·손익은 종목 통화, value_krw만 KRW 환산
export interface Holding {
  symbol: string
  name: string
  currency: string
  quantity: number
  avg_price: number
  price: number
  value: number
  pnl: number
  value_krw: number
}

// 통화별 현금 — value는 KRW 환산 (rate = 1단위당 KRW)
export interface Balance {
  currency: string
  amount: number
  rate: number
  value: number
}

export interface Account {
  event: string | null
  initial_cash: number
  balances: Balance[]
  holdings: Holding[]
  total_value: number
  return_rate: number
}

export interface Trade {
  id: number
  symbol: string
  name: string
  currency: string
  side: 'buy' | 'sell'
  quantity: number
  price: number
  amount: number
  realized_pnl: number | null
  executed_at: string
}

export interface StockEvent {
  slug: string
  title: string
  description: string
  initial_cash: number
  start_date: string
  end_date: string
}

// 프로필 조회가 실패하면 username·display_name이 null로 온다 (순위는 유지)
export interface RankEntry {
  username: string | null
  display_name: string | null
  avatar_url: string | null
  return_rate: number
}

// 실패 응답의 detail(서버 한글 메시지)을 에러로 올린다
async function json<T>(res: Response): Promise<T> {
  if (res.ok) return res.json()
  const detail = await res.json().then((b) => b.detail, () => null)
  throw new Error(typeof detail === 'string' ? detail : `요청 실패 (${res.status})`)
}

const eventQuery = (event?: string) => (event ? `?event=${encodeURIComponent(event)}` : '')

export interface StockHit {
  symbol: string
  name: string
  market: string
  kind: 'stock' | 'etf'
  currency: string
  price: number | null
}

// 종목 검색 — signal로 이전 요청을 취소한다
export const searchStocks = async (q: string, signal?: AbortSignal) =>
  json<StockHit[]>(await send(`/api/stocks/search?q=${encodeURIComponent(q)}`, { signal }))

// 종목 목록 — group: 국내 kospi·kosdaq·etf, 해외 stock·etf
// 등록된 순으로 앞에서 limit개. has_more — 더 있는지
export const fetchStocks = async (domestic: boolean, group: string, limit: number) =>
  json<{ session: MarketSession; has_more: boolean; stocks: Stock[] }>(
    await send(`/api/stocks/${domestic ? 'domestic' : 'overseas'}?group=${group}&limit=${limit}`),
  )
// 가격 틱 — t는 수집 시각(UTC ISO)
export interface Tick {
  t: string
  price: number
}
// 차트용 가격 틱 — 틱이 있는 최근 days개 날짜(KST) 전체
export const fetchTicks = async (symbol: string, days = 2) =>
  json<Tick[]>(await send(`/api/stocks/${encodeURIComponent(symbol)}/ticks?days=${days}`))
// 종목 상세 — 목록 한 줄과 같은 값. 없거나 꺼진 종목은 404
export const fetchStock = async (symbol: string) => json<Stock>(await send(`/api/stocks/${encodeURIComponent(symbol)}`))
// 주문 확인용 실시간 가격 — 누른 순간 KIS에서 받은 값 (로그인·주문 가능 시간에만). quoted_at은 받은 시각(UTC ISO).
// valid_seconds(30초) 안에 낸 주문(placeTrade)이 이 가격으로 체결된다 — 서버는 오가는 시간을 고려해 35초까지 받는다
export type Quote = { symbol: string; price: number; quoted_at: string; valid_seconds: number }
export const fetchQuote = async (symbol: string) =>
  json<Quote>(await send(`/api/stocks/${encodeURIComponent(symbol)}/quote`))
// 주요 지수·환율 — 실패한 항목은 price·prev_close가 null
export type MarketIndex = { name: string; price: number | null; prev_close: number | null }
export const fetchIndices = async () => json<MarketIndex[]>(await send('/api/indices'))
// 관심 종목 — 로그인 사용자 본인 것. 목록은 종목 코드
export const fetchWatchlist = async () => json<string[]>(await send('/api/watchlist'))
export const setWatched = async (symbol: string, watched: boolean) =>
  json<{ symbol: string; watched: boolean }>(
    await send(`/api/watchlist/${encodeURIComponent(symbol)}`, { method: watched ? 'PUT' : 'DELETE' }),
  )
export const fetchEvents = async () => json<StockEvent[]>(await send('/api/events'))
export const fetchAccount = async (event?: string) => json<Account>(await send(`/api/account${eventQuery(event)}`))
// 체결 내역 — symbol을 주면 그 종목만, limit개까지 (서버 기본 50)
export const fetchTrades = async (event?: string, { symbol, limit }: { symbol?: string; limit?: number } = {}) => {
  const query = new URLSearchParams()
  if (event) query.set('event', event)
  if (symbol) query.set('symbol', symbol)
  if (limit) query.set('limit', String(limit))
  const qs = query.toString()
  return json<Trade[]>(await send(`/api/account/trades${qs ? `?${qs}` : ''}`))
}
export const fetchLeaderboard = async (query: string) => json<RankEntry[]>(await send(`/api/leaderboard?${query}`))

// 시장가 주문 — 직전에 fetchQuote로 확인한 실시간 가격으로 즉시 전량 체결된다 (확인 가격이 만료되면 409)
export async function placeTrade(body: { symbol: string; side: 'buy' | 'sell'; quantity: number; event?: string }) {
  return json<Trade>(
    await send('/api/trades', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

// 로그인은 agisaja.com 로그인 페이지에서 하고 ?next=로 이 페이지에 돌아온다
export const loginUrl = () => `${AUTH_ORIGIN}/login?next=${encodeURIComponent(window.location.href)}`

// 프로필 — 닉네임 2–20자. 아바타는 이미지 파일 그대로 본문에 (PNG·JPEG·WebP, 256KB 이하)
export const updateProfile = async (display_name: string) =>
  json<User>(
    await send('/api/me/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name }),
    }),
  )
// 아이디 — stock 서비스 안에서만 바뀐다 (agisaja.com 로그인 아이디는 그대로)
export const updateUsername = async (username: string) =>
  json<User>(
    await send('/api/me/username', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username }),
    }),
  )
export const uploadAvatar = async (image: Blob) =>
  json<User>(await send('/api/me/avatar', { method: 'PUT', headers: { 'Content-Type': image.type }, body: image }))
export const deleteAvatar = async () => json<User>(await send('/api/me/avatar', { method: 'DELETE' }))

// agisaja.com에서 로그아웃해야 refresh 토큰까지 폐기되고 두 도메인이 함께 로그아웃된다
export async function logout(): Promise<void> {
  await fetch(`${AUTH_ORIGIN}/api/auth/logout`, { method: 'POST', credentials: 'include' })
}
