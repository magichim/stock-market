import { useEffect, useState } from 'react'
import { fetchStock, fetchTicks, fetchWatchlist, setWatched, type Stock, type Tick } from '../api'
import { money, pct, trendClass } from '../format'
import { LazyPriceChart } from './LazyPriceChart'
import { StockLogo } from './StockLogo'
import { WatchToggle } from './WatchToggle'

// 종목 상세 (/stocks/{symbol}) — PC는 왼쪽 1/3에 현재가·전일 대비, 오른쪽 2/3에 최근 2일 가격 차트. 모바일은 요약이 위.
// 목록과 같이 30초마다 다시 읽는다. 로그인하면 이름 오른쪽에 관심 종목 토글(별)을 보여준다
export function StockDetailView({ symbol, loggedIn }: { symbol: string; loggedIn: boolean }) {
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
    // 차트는 실패해도 요약은 보여준다 — 다음 갱신 때 다시 받는다
    const loadTicks = () => fetchTicks(symbol).then((list) => alive && setTicks({ symbol, list }), () => {})
    load()
    loadTicks()
    const timer = setInterval(() => {
      load()
      loadTicks()
    }, 30_000)
    return () => {
      alive = false
      clearInterval(timer)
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

  const stock = data?.symbol === symbol ? data.stock : null
  const chartTicks = ticks?.symbol === symbol ? ticks.list : null
  if (!stock) return message ? <p className="notice">{message}</p> : null

  const diff = stock.price !== null && stock.close_price ? stock.price - stock.close_price : null
  return (
    <div className="stock-detail">
      <section className="panel stock-summary">
        {message && <p className="notice">{message}</p>}
        <div className="stock-summary-head">
          <StockLogo symbol={stock.symbol} name={stock.name} size={40} />
          <div>
            <h2>{stock.name}</h2>
            <div className="dim">
              {stock.symbol} · {stock.market}
            </div>
          </div>
          {watched !== null && (
            <WatchToggle name={stock.name} watched={watched} disabled={toggling} onClick={toggleWatch} />
          )}
        </div>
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
      </section>
      {/* 오른쪽 2/3 — 최근 2일 가격 차트. 틱을 받기 전에는 같은 높이의 빈 영역 */}
      <section className="panel stock-detail-main">
        {chartTicks === null ? (
          <div className="price-chart" />
        ) : chartTicks.length === 0 ? (
          <p className="dim">가격 기록이 없습니다.</p>
        ) : (
          <LazyPriceChart
            ticks={chartTicks}
            currency={stock.currency}
            live={stock.tradable}
          />
        )}
      </section>
    </div>
  )
}
