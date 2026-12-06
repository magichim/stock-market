import { useCallback, useEffect, useState } from 'react'
import {
  fetchQuote,
  fetchStock,
  fetchTicks,
  fetchWatchlist,
  loginUrl,
  placeTrade,
  setWatched,
  type MarketStatus,
  type Quote,
  type Stock,
  type Tick,
  type Trade,
} from '../api'
import { money, pct, trendClass } from '../format'
import { AlertLayer } from './AlertLayer'
import { LazyPriceChart } from './LazyPriceChart'
import { StockActivity } from './StockActivity'
import { StockLogo } from './StockLogo'
import { WatchToggle } from './WatchToggle'

// 새 틱을 차트 끝에 붙인다 — 이미 있는 시각이면 그대로, 틱이 있는 최근 2일(KST 날짜)만 남긴다 (서버 /ticks?days=2와 같은 범위)
const kstDay = (t: string) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })
function appendTick(list: Tick[], tick: Tick): Tick[] {
  if (list.length && new Date(list[list.length - 1].t) >= new Date(tick.t)) return list
  const next = [...list, tick]
  const days = [...new Set(next.map((t) => kstDay(t.t)))].slice(-2)
  return next.filter((t) => days.includes(kstDay(t.t)))
}

// 국내 장 상태 표시 — 시각은 서버가 준 다음 변경 시각(KST)
const hhmm = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' })
    : ''
const marketLabel = ({ phase, next_change_at: at }: MarketStatus) =>
  ({
    pre: `NXT 프리마켓 · ${hhmm(at)} 종료`,
    gap: `정규장 ${hhmm(at)} 시작`,
    regular: at ? `정규장 · ${hhmm(at)} 마감` : '정규장',
    after: `NXT 애프터마켓 · ${hhmm(at)} 종료`,
    closed: '장 마감',
    holiday: '휴장일',
  })[phase]
const isOpen = (m: MarketStatus) => m.phase === 'pre' || m.phase === 'regular' || m.phase === 'after'

// 지금 주문할 수 없는 이유 — 장 상태(국내)에 맞춘 안내. 주문할 수 있으면(tradable) null
// hours는 이 종목의 거래 시간 — 알림에서 목록으로 보여준다 (해외는 비움)
type TradeBlock = { title: string; text: string; hours: string[] }
function tradeBlock(stock: Stock): TradeBlock | null {
  if (stock.tradable) return null
  const m = stock.market_status
  const title = '주문할 수 없는 시간입니다'
  if (!m) return { title, text: '해외 장 거래 시간에만 주문할 수 있습니다.', hours: [] }
  const nxt = stock.nxt_tradable
  const start = nxt ? '08:00' : '09:00'
  const hours = nxt
    ? ['NXT 프리마켓 08:00–08:50', '정규장 09:00–15:30', 'NXT 애프터마켓 15:30–20:00']
    : ['정규장 09:00–15:30']
  switch (m.phase) {
    case 'holiday':
      return { title: '휴장일입니다', text: `오늘은 장이 열리지 않습니다. 다음 개장일 ${start}부터 주문할 수 있습니다.`, hours }
    case 'closed': {
      // 08:00 전이면 다음 변경 시각이 오늘, 20:00 뒤면 내일
      const today = m.next_change_at !== null && kstDay(m.next_change_at) === kstDay(new Date().toISOString())
      return today
        ? { title: '장 시작 전입니다', text: `개장일 ${start}부터 주문할 수 있습니다.`, hours }
        : { title: '장이 마감되었습니다', text: `다음 개장일 ${start}부터 주문할 수 있습니다.`, hours }
    }
    case 'gap':
      return { title, text: `프리마켓 종료 후 정규장 시작(${hhmm(m.next_change_at)}) 전에는 주문할 수 없습니다.`, hours }
    case 'pre':
    case 'after':
      return {
        title: 'NXT 미거래 종목입니다',
        text: `NXT ${m.phase === 'pre' ? '프리마켓' : '애프터마켓'}에는 NXT 거래 종목만 주문할 수 있습니다.`,
        hours,
      }
    default:
      return { title, text: '지금은 주문할 수 없습니다.', hours }
  }
}

type Side = 'buy' | 'sell'
const sideLabel = (side: Side) => (side === 'buy' ? '매수' : '매도')
// 매수·매도를 눌렀을 때 띄우는 레이어 — 주문 불가 이유 | 실시간 가격 확인·주문 | 체결 결과 | 가격 조회 실패 | 로그인 안내
// deadline — 이 가격으로 주문할 수 있는 마지막 시각(ms) = 가격을 요청하기 직전 시각 + valid_seconds(30초). 서버는 받은 뒤 35초까지 받아 준다
type ConfirmLayer = { kind: 'confirm'; side: Side; shown: number | null; quote: Quote; currency: string; deadline: number }
type TradeLayer =
  | ({ kind: 'block' } & TradeBlock)
  | ConfirmLayer
  | { kind: 'done'; trade: Trade }
  | { kind: 'error'; text: string }
  | { kind: 'login' }

function TradeLayerView({
  layer,
  event,
  onClose,
  onDone,
}: {
  layer: TradeLayer
  event?: string
  onClose: () => void
  onDone: (trade: Trade) => void
}) {
  switch (layer.kind) {
    case 'block':
      return (
        <AlertLayer title={layer.title} onClose={onClose}>
          <p>{layer.text}</p>
          {layer.hours.length > 0 && (
            <>
              <p className="dim">거래 시간</p>
              <ul className="alert-list">
                {layer.hours.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
            </>
          )}
        </AlertLayer>
      )
    case 'login':
      return (
        <AlertLayer
          title="로그인이 필요합니다"
          onClose={onClose}
          action={{ label: '로그인', className: 'btn-primary', onClick: () => (window.location.href = loginUrl()) }}
        >
          <p>로그인하고 이 종목을 주문해 보세요.</p>
        </AlertLayer>
      )
    case 'error':
      return (
        <AlertLayer title="실시간 가격을 받지 못했습니다" onClose={onClose}>
          <p>{layer.text}</p>
        </AlertLayer>
      )
    case 'confirm':
      return <ConfirmTrade layer={layer} event={event} onClose={onClose} onDone={onDone} />
    case 'done': {
      const { trade } = layer
      return (
        <AlertLayer title={`${sideLabel(trade.side)} 체결되었습니다`} onClose={onClose}>
          <dl className="alert-compare">
            <dt>수량</dt>
            <dd>{trade.quantity.toLocaleString('ko-KR')}주</dd>
            <dt>체결가</dt>
            <dd>{money(trade.price, trade.currency)}</dd>
            <dt>{trade.side === 'buy' ? '매수 금액' : '매도 금액'}</dt>
            <dd>{money(trade.amount, trade.currency)}</dd>
            {trade.realized_pnl !== null && (
              <>
                <dt>실현손익</dt>
                <dd className={trendClass(trade.realized_pnl)}>
                  {trade.realized_pnl > 0 ? '+' : ''}
                  {money(trade.realized_pnl, trade.currency)}
                </dd>
              </>
            )}
          </dl>
        </AlertLayer>
      )
    }
  }
}

// 실시간 가격 확인과 주문 — 화면 가격과 방금 받은 실시간 가격을 비교해 보여 주고, 수량을 받아 그 가격으로 주문한다.
// 서버는 확인 가격을 valid_seconds보다 조금 더(35초) 기억해 두었다가 그 안의 주문을 이 가격으로 체결한다. 실패하면 레이어에 이유를 보여 준다
function ConfirmTrade({
  layer,
  event,
  onClose,
  onDone,
}: {
  layer: ConfirmLayer
  event?: string
  onClose: () => void
  onDone: (trade: Trade) => void
}) {
  const { side, shown, quote, currency, deadline } = layer
  const label = sideLabel(side)
  const diff = shown === null ? null : quote.price - shown
  // 남은 시간 — 0초가 되면 주문 버튼·수량 입력을 막는다
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (t >= deadline) clearInterval(timer)
    }, 250)
    return () => clearInterval(timer)
  }, [deadline])
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000))
  const expired = remaining === 0
  const [qty, setQty] = useState('1')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const quantity = Number(qty)
  const valid = Number.isInteger(quantity) && quantity > 0

  const submit = async () => {
    setSending(true)
    setError('')
    try {
      onDone(await placeTrade({ symbol: quote.symbol, side, quantity, event }))
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label}하지 못했습니다.`)
      setSending(false)
    }
  }

  return (
    <AlertLayer
      title={`이 가격으로 ${label}하시겠습니까?`}
      onClose={onClose}
      action={{
        label: sending ? `${label} 중` : label,
        className: side === 'buy' ? 'btn-buy' : 'btn-sell',
        disabled: sending || !valid || expired,
        onClick: submit,
      }}
    >
      <p>화면의 가격은 수집 회차마다 갱신된 값이라, 방금 거래소에서 받은 실시간 가격과 차이가 있을 수 있습니다.</p>
      <dl className="alert-compare">
        <dt>화면 가격</dt>
        <dd>{shown === null ? '—' : money(shown, currency)}</dd>
        <dt>실시간 가격</dt>
        <dd>{money(quote.price, currency)}</dd>
        <dt>차이</dt>
        <dd className={diff === null ? '' : trendClass(diff)}>
          {diff === null ? '—' : diff === 0 ? '없음' : `${diff > 0 ? '+' : ''}${money(diff, currency)}`}
        </dd>
      </dl>
      <label className="alert-field">
        <span>수량</span>
        <input
          // 숫자만 — type=number는 e·+·-·소수점이 들어가므로 text + 입력값에서 숫자 아닌 글자를 지운다. 비우면 0, 앞자리 0은 지운다(05 → 5).
          // 최대 1,000,000주(서버 상한). 0주면 주문 버튼을 막는다
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={7}
          value={qty}
          disabled={sending || expired}
          onChange={(e) => setQty(e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '') || '0')}
        />
        <span>주</span>
      </label>
      {/* 주문 금액 — 줄은 항상 두고 값만 바꾼다 (0주면 0원). 입력에 따라 레이어 높이가 바뀌지 않게 */}
      <div className="alert-total">
        <span>주문 금액</span>
        <strong>{money(quote.price * quantity, currency)}</strong>
      </div>
      {expired ? (
        <p className="notice">확인한 가격이 만료되었습니다. 창을 닫고 매수·매도를 다시 눌러 주세요.</p>
      ) : (
        <p className="dim">
          <strong className="alert-count">{remaining}초</strong> 안에 주문해야 이 가격으로 체결됩니다.
        </p>
      )}
      {error && <p className="notice">{error}</p>}
    </AlertLayer>
  )
}

// ready(첫 응답) 전 자리 표시 — 실제 화면과 같은 배치의 글자 없는 회색 막대 (요약·매도/매수·차트)
function StockDetailSkeleton() {
  return (
    <div className="stock-detail">
      <section className="panel stock-summary">
        <div className="stock-summary-head">
          <span className="skeleton skeleton-logo" />
          <div className="skeleton-name">
            <span className="skeleton skeleton-lg" style={{ width: '60%' }} />
            <span className="skeleton" style={{ width: '40%' }} />
          </div>
        </div>
        <span className="skeleton" style={{ width: '35%' }} />
        <span className="skeleton skeleton-price" style={{ width: '55%' }} />
        <span className="skeleton" style={{ width: '45%' }} />
        <div className="trade-actions">
          <span className="skeleton skeleton-btn" />
          <span className="skeleton skeleton-btn" />
        </div>
      </section>
      <section className="panel stock-detail-main">
        <div className="price-chart">
          <span className="skeleton skeleton-chart" />
        </div>
      </section>
    </div>
  )
}

// 종목 상세 (/stocks/{symbol}) — PC는 왼쪽 1/3에 현재가·전일 대비, 오른쪽 2/3에 최근 2일 가격 차트. 모바일은 요약이 위.
// 처음에 상세·틱을 한 번 받고, 이후에는 수집 회차마다 서버가 보내는 값(SSE)으로 갱신한다.
// 로그인하면 이름 오른쪽에 관심 종목 토글(별)을 보여준다
export function StockDetailView({
  symbol,
  loggedIn,
  event,
  accountName,
}: {
  symbol: string
  loggedIn: boolean
  event?: string // 화면 위에서 고른 계좌 — 없으면 기본 계좌
  accountName: string
}) {
  // 어느 종목의 것인지 함께 둔다 — 다른 종목으로 바뀐 직후에는 아무것도 그리지 않는다
  const [data, setData] = useState<{ symbol: string; stock: Stock } | null>(null)
  const [message, setMessage] = useState('')
  // 차트용 가격 틱 (틱이 있는 최근 2일) — 어느 종목의 것인지 함께 둔다
  const [ticks, setTicks] = useState<{ symbol: string; list: Tick[] } | null>(null)

  useEffect(() => {
    let alive = true
    setMessage('')
    const load = () =>
      fetchStock(symbol).then(
        (stock) => {
          if (!alive) return
          setData({ symbol, stock })
          setMessage('')
        },
        (err) => alive && setMessage(err instanceof Error ? err.message : '종목을 불러오지 못했습니다.'),
      )
    // 차트는 실패해도 요약은 보여준다 — 다음 ready 때 다시 받는다
    const loadTicks = () => fetchTicks(symbol).then((list) => alive && setTicks({ symbol, list }), () => {})
    // 상세·틱은 ready 때 받는다 — ready가 구독 확인 직후(보통 0.5초 안)에 오므로 미리 받았다가 다시 받을 필요가 없다.
    // ready가 늦으면(SSE가 막힌 환경 등) 3초 뒤 받는다
    const fallback = setTimeout(() => {
      load()
      loadTicks()
    }, 3_000)

    // 실시간 갱신(SSE, 공개 API라 인증과 무관) — 메시지는 상세 API와 같은 모양. 현재가로 요약을 바꾸고 차트 끝에 틱을 붙인다.
    // ready는 서버가 이 종목 구독을 Redis에서 확인했다는 신호(처음 연결·브라우저 재연결·서버의 Redis 재연결 뒤) —
    // pub/sub은 지난 값을 주지 않으므로 그때마다 상세·틱을 다시 받아 구독 전·끊긴 동안 놓친 회차를 메운다
    const source = new EventSource(`/api/stocks/${encodeURIComponent(symbol)}/stream`)
    source.addEventListener('ready', () => {
      clearTimeout(fallback)
      load()
      loadTicks()
    })
    source.onmessage = (event) => {
      const stock: Stock = JSON.parse(event.data)
      setData({ symbol, stock })
      setMessage('')
      if (stock.price === null || !stock.price_at) return
      const tick = { t: stock.price_at, price: stock.price }
      setTicks((cur) => (cur?.symbol === symbol ? { symbol, list: appendTick(cur.list, tick) } : cur))
    }
    return () => {
      alive = false
      clearTimeout(fallback)
      source.close()
    }
  }, [symbol])

  // 관심 종목 여부 — 어느 종목의 것인지 함께 둔다. 비로그인이거나 아직 모르면 별을 그리지 않는다
  const [watch, setWatch] = useState<{ symbol: string; on: boolean } | null>(null)
  const [toggling, setToggling] = useState(false)
  useEffect(() => {
    if (!loggedIn) return
    let alive = true
    // 실패해도 상세는 보여준다 — 관심 종목이 아닌 것으로 시작 (목록과 같다)
    fetchWatchlist().then(
      (symbols) => alive && setWatch({ symbol, on: symbols.includes(symbol) }),
      () => alive && setWatch({ symbol, on: false }),
    )
    return () => {
      alive = false
    }
  }, [loggedIn, symbol])
  const watched = loggedIn && watch?.symbol === symbol ? watch.on : null

  // 누르면 바로 바꿔 보여주고, 실패하면 되돌린다. 요청 중에는 막는다
  const toggleWatch = async () => {
    const on = !watched
    setWatch({ symbol, on })
    setToggling(true)
    try {
      await setWatched(symbol, on)
    } catch (err) {
      setWatch({ symbol, on: !on })
      setMessage(err instanceof Error ? err.message : '관심 종목을 바꾸지 못했습니다.')
    } finally {
      setToggling(false)
    }
  }

  // 매수·매도 — 장 상태상 주문할 수 없으면 이유를, 주문할 수 있으면 KIS에서 바로 받은 실시간 가격을 화면 가격과 비교해 보여 주고 묻는다.
  // 레이어는 어느 종목의 것인지 함께 둔다. 확인 레이어에서 수량을 받아 그 실시간 가격으로 주문한다 (ConfirmTrade)
  const [layer, setLayer] = useState<{ symbol: string; layer: TradeLayer } | null>(null)
  const [quoting, setQuoting] = useState<Side | null>(null)
  const closeLayer = useCallback(() => setLayer(null), [])
  // 체결되면 결과를 보여 주고 내 보유·최근 거래를 다시 받는다
  const [traded, setTraded] = useState(0)
  const onTraded = (trade: Trade) => {
    setLayer({ symbol, layer: { kind: 'done', trade } })
    setTraded((n) => n + 1)
  }
  const handleTrade = async (side: Side) => {
    const current = data?.symbol === symbol ? data.stock : null
    if (!current) return
    const block = tradeBlock(current)
    if (block) return setLayer({ symbol, layer: { kind: 'block', ...block } })
    if (!loggedIn) return setLayer({ symbol, layer: { kind: 'login' } })
    setQuoting(side)
    const startedAt = Date.now() // 서버가 확인 가격을 저장하기 전 — 화면의 만료가 서버보다 늦지 않게
    try {
      const quote = await fetchQuote(symbol)
      setLayer({
        symbol,
        layer: {
          kind: 'confirm',
          side,
          shown: current.price,
          quote,
          currency: current.currency,
          deadline: startedAt + quote.valid_seconds * 1000,
        },
      })
    } catch (err) {
      const text = err instanceof Error ? err.message : '실시간 가격을 받지 못했습니다.'
      setLayer({ symbol, layer: { kind: 'error', text } })
    } finally {
      setQuoting(null)
    }
  }

  // 장 구간이 바뀌는 시각에 상세를 다시 받는다 — SSE는 수집 회차에만 오므로 경계(예: 15:30)가 회차가 아니면 표시가 남는다.
  // 경계 1초 뒤에 받고, 이미 지났는데 서버가 같은 시각을 주면(기기 시계가 빠름) 30초 뒤 다시 받는다
  const nextChange = data?.symbol === symbol ? data.stock.market_status?.next_change_at : null
  const nextChangeMs = nextChange ? new Date(nextChange).getTime() : null
  const [recheck, setRecheck] = useState(0)
  useEffect(() => {
    if (nextChangeMs === null) return
    const remaining = nextChangeMs - Date.now()
    const delay = remaining > 0 ? remaining + 1_000 : recheck ? 30_000 : 1_000
    const timer = setTimeout(() => {
      fetchStock(symbol).then(
        (fresh) => {
          setData({ symbol, stock: fresh })
          const next = fresh.market_status?.next_change_at
          if (next && new Date(next).getTime() === nextChangeMs) setRecheck((n) => n + 1)
        },
        () => setRecheck((n) => n + 1),
      )
    }, delay)
    return () => clearTimeout(timer)
  }, [symbol, nextChangeMs, recheck])

  const stock = data?.symbol === symbol ? data.stock : null
  const chartTicks = ticks?.symbol === symbol ? ticks.list : null
  if (!stock) return message ? <p className="notice">{message}</p> : <StockDetailSkeleton />

  const diff = stock.price !== null && stock.close_price ? stock.price - stock.close_price : null
  const domestic = stock.currency === 'KRW'
  // 거래정지·조회 불가 종목은 주문을 받지 않는다 — 버튼을 막는다
  const blocked = stock.trading_halted || stock.unavailable
  // 종목 상태 안내 — 조회 불가 > 거래정지 > NXT 미거래 순으로 하나만
  const status = stock.unavailable
    ? { alert: true, text: '시세를 조회할 수 없는 종목입니다. 가격이 갱신되지 않고 주문할 수 없습니다.' }
    : stock.trading_halted
      ? { alert: true, text: '거래정지 종목입니다. 정지가 풀리면 다음 개장일부터 다시 거래할 수 있습니다.' }
      : domestic && !stock.nxt_tradable
        ? { alert: false, text: 'NXT에서 거래되지 않는 종목입니다. 정규장(09:00–15:30)에만 거래할 수 있습니다.' }
        : null
  return (
    <div className="stock-detail">
      <section className="panel stock-summary">
        {message && <p className="notice">{message}</p>}
        <div className="stock-summary-head">
          <StockLogo symbol={stock.symbol} name={stock.name} size={40} />
          <div>
            <h2>{stock.name}</h2>
            <div className="dim stock-summary-meta">
              {stock.symbol} · {stock.market}
              {/* 조회 불가 종목의 NXT 여부는 마지막 확인 값이라 표시하지 않는다 */}
              {domestic && stock.nxt_tradable && !stock.unavailable && <span className="stock-badge">NXT</span>}
              {stock.trading_halted && <span className="stock-badge stock-badge-alert">거래정지</span>}
              {stock.unavailable && <span className="stock-badge stock-badge-alert">조회 불가</span>}
            </div>
          </div>
          {watched !== null && (
            <WatchToggle name={stock.name} watched={watched} disabled={toggling} onClick={toggleWatch} />
          )}
        </div>
        {stock.market_status && (
          <div className="market-phase">
            <span className={isOpen(stock.market_status) ? 'market-dot open' : 'market-dot'} />
            {marketLabel(stock.market_status)}
          </div>
        )}
        <div className="stock-summary-price">{stock.price === null ? '—' : money(stock.price, stock.currency)}</div>
        <div className="stock-summary-change">
          <span className="dim">전일 대비</span>
          {diff === null ? (
            <span className="dim">—</span>
          ) : (
            <span className={trendClass(diff)}>
              {diff > 0 ? '+' : ''}
              {money(diff, stock.currency)} ({pct(diff / stock.close_price!)})
            </span>
          )}
        </div>
        {status && <p className={status.alert ? 'stock-status alert' : 'stock-status'}>{status.text}</p>}
        {/* PC는 요약 패널 맨 아래, 모바일은 화면 하단에 고정 (stock-detail.css) */}
        <div className="trade-actions">
          <button className="btn btn-sell" disabled={blocked || quoting !== null} onClick={() => handleTrade('sell')}>
            {quoting === 'sell' ? '확인 중' : '매도'}
          </button>
          <button className="btn btn-buy" disabled={blocked || quoting !== null} onClick={() => handleTrade('buy')}>
            {quoting === 'buy' ? '확인 중' : '매수'}
          </button>
        </div>
      </section>
      {layer?.symbol === symbol && (
        <TradeLayerView layer={layer.layer} event={event} onClose={closeLayer} onDone={onTraded} />
      )}
      {/* 오른쪽 2/3 — 최근 2일 가격 차트. 틱을 받기 전에는 같은 높이의 빈 영역 */}
      <section className="panel stock-detail-main">
        {chartTicks === null ? (
          <div className="price-chart">
            <span className="skeleton skeleton-chart" />
          </div>
        ) : chartTicks.length === 0 ? (
          <p className="dim">가격 기록이 없습니다.</p>
        ) : (
          <LazyPriceChart ticks={chartTicks} currency={stock.currency} live={stock.tradable} />
        )}
      </section>
      {/* 내 보유·최근 거래 — PC는 왼쪽 요약 아래, 모바일은 차트 아래 */}
      <StockActivity
        symbol={stock.symbol}
        loggedIn={loggedIn}
        event={event}
        accountName={accountName}
        price={stock.price}
        currency={stock.currency}
        reload={traded}
      />
    </div>
  )
}
