import { useEffect, useState } from 'react'
import { fetchStocks, placeTrade, type MarketSession, type Stock, type StockHit } from '../api'
import { money, pct, trendClass } from '../format'
import { StockLogo } from './StockLogo'

// 매수·매도 일시 중단 — true로 바꾸면 다시 주문할 수 있다 (화면만 막는다. API는 그대로)
const TRADING_ENABLED = false

const SESSION_TEXT = {
  regular: '장 운영 중 · 주문은 최신가로 즉시 체결됩니다',
  nxt: 'NXT 거래 시간 · NXT에서 거래되는 종목만 주문할 수 있습니다',
  closed: '장 마감 · 평일 08:00–20:00에 거래할 수 있습니다 (NXT 미거래 종목은 09:00–15:30)',
}

// 종목 구분 — 서버가 구분별로 나눠 준다 (?group=). 국내는 시장(KOSPI·KOSDAQ)·ETF, 해외는 단일·ETF
const GROUPS = {
  domestic: [
    { key: 'kospi', label: 'KOSPI' },
    { key: 'kosdaq', label: 'KOSDAQ' },
    { key: 'etf', label: 'ETF' },
  ],
  overseas: [
    { key: 'stock', label: '단일' },
    { key: 'etf', label: 'ETF' },
  ],
}
const groupOf = (s: StockHit) => (s.kind === 'etf' ? 'etf' : s.currency === 'KRW' ? s.market.toLowerCase() : 'stock')

// 국내(/api/stocks/domestic) 또는 해외(/api/stocks/overseas) 종목 목록을 구분별로 + 시장가 매수·매도. 가격은 30초마다 다시 읽는다 (서버 수집 주기 기본 1시간)
export function StocksView({
  domestic,
  loggedIn,
  event,
  focus,
}: {
  domestic: boolean
  loggedIn: boolean
  event?: string
  focus?: StockHit | null
}) {
  const groups = domestic ? GROUPS.domestic : GROUPS.overseas
  const [group, setGroup] = useState(() => (focus ? groupOf(focus) : groups[0].key))
  // 불러온 목록 — 어느 구분의 것인지 함께 둔다. 지금 구분과 다르면(바꾼 직후) 아무것도 그리지 않는다
  const [list, setList] = useState<{ group: string; stocks: Stock[] } | null>(null)
  const stocks = list?.group === group ? list.stocks : null
  const [session, setSession] = useState<MarketSession>(null)
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [message, setMessage] = useState('')
  // 검색으로 종목을 고르면 그 종목의 구분으로 바꾼다 — 렌더 중에 바꿔 이전 구분을 다시 부르지 않는다
  const [prevFocus, setPrevFocus] = useState(focus)
  if (focus !== prevFocus) {
    setPrevFocus(focus)
    if (focus) setGroup(groupOf(focus))
  }
  // 진행 중인 주문 — 끝날 때까지 모든 주문 버튼을 막고, 누른 버튼은 '매수 중'처럼 표시한다
  const [pending, setPending] = useState<{ symbol: string; side: 'buy' | 'sell' } | null>(null)

  // 지금 구분만 불러온다. 구분을 바꾸면 늦게 온 이전 구분 응답은 버린다
  useEffect(() => {
    let alive = true
    const load = () =>
      fetchStocks(domestic, group).then(
        (data) => {
          if (!alive) return
          setList({ group, stocks: data.stocks })
          setSession(data.session)
        },
        (err) => alive && setMessage(err instanceof Error ? err.message : '종목을 불러오지 못했습니다.'),
      )
    load()
    const timer = setInterval(load, 30_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [domestic, group])

  // 검색에서 고른 종목으로 한 번 스크롤 — 그 종목이 목록에 들어온 뒤에
  const [scrolled, setScrolled] = useState<typeof focus>(null)
  const target = focus && focus !== scrolled && stocks?.some((s) => s.symbol === focus.symbol) ? focus : null
  const [focused, setFocused] = useState<string | null>(null)
  useEffect(() => {
    if (!target) return
    setScrolled(target)
    document.getElementById(`stock-${target.symbol}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setFocused(target.symbol)
  }, [target])
  useEffect(() => {
    if (!focused) return
    const timer = setTimeout(() => setFocused(null), 1600)
    return () => clearTimeout(timer)
  }, [focused])

  const trade = async (symbol: string, side: 'buy' | 'sell') => {
    const quantity = quantities[symbol] || 1
    setPending({ symbol, side })
    try {
      const t = await placeTrade({ symbol, side, quantity, event })
      setMessage(`${t.name} ${t.quantity}주 ${side === 'buy' ? '매수' : '매도'} 체결 · ${money(t.price, t.currency)}`)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '주문에 실패했습니다.')
    } finally {
      setPending(null)
    }
  }
  const sideLabel = (symbol: string, side: 'buy' | 'sell') =>
    `${side === 'buy' ? '매수' : '매도'}${pending?.symbol === symbol && pending.side === side ? ' 중' : ''}`

  // 종목 한 줄
  const stockRow = (s: Stock) => {
    const change = s.price && s.close_price ? s.price / s.close_price - 1 : null
    return (
      <li key={s.symbol} id={`stock-${s.symbol}`} className={s.symbol === focused ? 'stock focused' : 'stock'}>
        <StockLogo symbol={s.symbol} name={s.name} size={40} />
        <div className="stock-info">
          <strong>{s.name}</strong>
          <div className="dim">
            {s.symbol} · {s.market}
          </div>
        </div>
        <div className="stock-close num">
          {s.close_price === null ? '—' : money(s.close_price, s.currency)}
          <div className="dim">전일 종가</div>
        </div>
        <div className="stock-price num">
          {s.price === null ? '—' : money(s.price, s.currency)}
          <div className={change === null ? 'dim' : trendClass(change)}>{change === null ? '—' : pct(change)}</div>
        </div>
        {loggedIn && (
          <div className="order">
            <input
              disabled={!TRADING_ENABLED}
              type="number"
              min={1}
              value={quantities[s.symbol] ?? 1}
              onChange={(e) => setQuantities({ ...quantities, [s.symbol]: Number(e.target.value) })}
            />
            <button className="btn btn-primary" disabled={!TRADING_ENABLED || !s.tradable || !!pending} onClick={() => trade(s.symbol, 'buy')}>
              {sideLabel(s.symbol, 'buy')}
            </button>
            <button className="btn btn-outline" disabled={!TRADING_ENABLED || !s.tradable || !!pending} onClick={() => trade(s.symbol, 'sell')}>
              {sideLabel(s.symbol, 'sell')}
            </button>
          </div>
        )}
      </li>
    )
  }

  return (
    <section className="panel">
      <p className="dim">{TRADING_ENABLED ? SESSION_TEXT[session ?? 'closed'] : '매수·매도는 잠시 중단되었습니다'}</p>
      {message && <p className="notice">{message}</p>}
      <div className="kind-filter">
        {groups.map((g) => (
          <button key={g.key} className={g.key === group ? 'active' : ''} onClick={() => setGroup(g.key)}>
            {g.label}
          </button>
        ))}
      </div>
      {stocks && (stocks.length === 0 ? <p className="dim">종목이 없습니다.</p> : <ul className="stocks">{stocks.map(stockRow)}</ul>)}
    </section>
  )
}
