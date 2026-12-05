import { useEffect, useState } from 'react'
import { fetchStocks, fetchWatchlist, setWatched, type Stock, type StockHit } from '../api'
import { money, pct, trendClass } from '../format'
import { StockLogo } from './StockLogo'

// 한 번에 늘리는 종목 수 — '더보기'마다 PAGE개씩
const PAGE = 50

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

// 국내(/api/stocks/domestic) 또는 해외(/api/stocks/overseas) 종목 목록 — 구분별, 사용자 거래량 많은 순으로 PAGE개씩.
// 불러온 범위 전체를 30초마다 다시 읽는다 (서버 수집 주기 기본 1시간)
// 로그인하면 줄마다 관심 종목 토글(별)을 보여준다
export function StocksView({
  domestic,
  loggedIn,
  focus,
}: {
  domestic: boolean
  loggedIn: boolean
  focus?: StockHit | null
}) {
  const groups = domestic ? GROUPS.domestic : GROUPS.overseas
  const [group, setGroup] = useState(() => (focus ? groupOf(focus) : groups[0].key))
  // 보여줄 개수 — 구분을 바꾸면 PAGE로 돌아간다
  const [limit, setLimit] = useState(PAGE)
  const selectGroup = (g: string) => {
    setGroup(g)
    setLimit(PAGE)
  }
  const [message, setMessage] = useState('')
  // 관심 종목 코드 — 비로그인이면 null이라 토글을 그리지 않는다
  const [watched, setWatchedSet] = useState<Set<string> | null>(null)
  // 불러온 목록 — 어느 구분·개수의 것인지 함께 둔다. 구분이 다르면(바꾼 직후) 아무것도 그리지 않는다.
  // 로그인 상태면 관심 목록까지 받은 뒤 그려, 별이 늦게 나타나 줄이 밀리지 않게 한다
  const [list, setList] = useState<{ group: string; limit: number; hasMore: boolean; stocks: Stock[] } | null>(null)
  const current = list?.group === group && (!loggedIn || watched) ? list : null
  const loadingMore = !!current && current.limit !== limit
  // 요청 중인 토글 — 끝날 때까지 막는다
  const [toggling, setToggling] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!loggedIn) {
      setWatchedSet(null)
      return
    }
    // 실패해도 목록은 보여준다 — 빈 관심 목록으로 시작
    fetchWatchlist().then((symbols) => setWatchedSet(new Set(symbols)), () => setWatchedSet(new Set()))
  }, [loggedIn])

  // 누르면 바로 바꿔 보여주고, 실패하면 되돌린다
  const toggleWatch = async (symbol: string) => {
    const on = !watched?.has(symbol)
    const flip = (add: boolean) =>
      setWatchedSet((cur) => {
        const next = new Set(cur)
        if (add) next.add(symbol)
        else next.delete(symbol)
        return next
      })
    flip(on)
    setToggling((cur) => new Set(cur).add(symbol))
    try {
      await setWatched(symbol, on)
    } catch (err) {
      flip(!on)
      setMessage(err instanceof Error ? err.message : '관심 종목을 바꾸지 못했습니다.')
    } finally {
      setToggling((cur) => {
        const next = new Set(cur)
        next.delete(symbol)
        return next
      })
    }
  }
  // 검색으로 종목을 고르면 그 종목의 구분으로 바꾼다 — 렌더 중에 바꿔 이전 구분을 다시 부르지 않는다
  const [prevFocus, setPrevFocus] = useState(focus)
  if (focus !== prevFocus) {
    setPrevFocus(focus)
    if (focus) selectGroup(groupOf(focus))
  }

  // 지금 구분의 앞 limit개를 불러온다. 구분·개수가 바뀌면 늦게 온 이전 응답은 버린다
  useEffect(() => {
    let alive = true
    const load = () =>
      fetchStocks(domestic, group, limit).then(
        (data) => alive && setList({ group, limit, hasMore: data.has_more, stocks: data.stocks }),
        (err) => alive && setMessage(err instanceof Error ? err.message : '종목을 불러오지 못했습니다.'),
      )
    load()
    const timer = setInterval(load, 30_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [domestic, group, limit])

  // 검색에서 고른 종목으로 한 번 스크롤 — 아직 불러온 범위 밖이면 찾을 때까지 PAGE개씩 늘린다
  const [scrolled, setScrolled] = useState<typeof focus>(null)
  const pending = focus && focus !== scrolled && current && !loadingMore ? focus : null
  const found = !!pending && current!.stocks.some((s) => s.symbol === pending.symbol)
  const needMore = !!pending && !found && current!.hasMore
  useEffect(() => {
    if (needMore) setLimit((n) => n + PAGE)
  }, [needMore])
  const target = found ? pending : null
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

  // 종목 한 줄
  const stockRow = (s: Stock) => {
    const change = s.price && s.close_price ? s.price / s.close_price - 1 : null
    return (
      <li key={s.symbol} id={`stock-${s.symbol}`} className={s.symbol === focused ? 'stock focused' : 'stock'}>
        {watched && (
          <button
            className={watched.has(s.symbol) ? 'watch-toggle active' : 'watch-toggle'}
            aria-pressed={watched.has(s.symbol)}
            aria-label={`${s.name} 관심 종목 ${watched.has(s.symbol) ? '해제' : '추가'}`}
            disabled={toggling.has(s.symbol)}
            onClick={() => toggleWatch(s.symbol)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.4l-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z" />
            </svg>
          </button>
        )}
        <StockLogo symbol={s.symbol} name={s.name} size={40} />
        <div className="stock-info">
          <strong>{s.name}</strong>
          <div className="dim">
            {s.symbol} · {s.market}
          </div>
        </div>
        <div className="stock-quote">
          <div className="stock-close num">
            {s.close_price === null ? '—' : money(s.close_price, s.currency)}
            <div className="dim">전일 종가</div>
          </div>
          <div className="stock-price num">
            {s.price === null ? '—' : money(s.price, s.currency)}
            <div className={change === null ? 'dim' : trendClass(change)}>{change === null ? '—' : pct(change)}</div>
          </div>
        </div>
      </li>
    )
  }

  return (
    <section className="panel">
      {message && <p className="notice">{message}</p>}
      <div className="kind-filter">
        {groups.map((g) => (
          <button key={g.key} className={g.key === group ? 'active' : ''} onClick={() => selectGroup(g.key)}>
            {g.label}
          </button>
        ))}
      </div>
      {current &&
        (current.stocks.length === 0 ? (
          <p className="dim">종목이 없습니다.</p>
        ) : (
          <ul className="stocks">{current.stocks.map(stockRow)}</ul>
        ))}
      {current?.hasMore && (
        <button className="btn btn-outline more" disabled={loadingMore} onClick={() => setLimit((n) => n + PAGE)}>
          {loadingMore ? '불러오는 중' : '더보기'}
        </button>
      )}
    </section>
  )
}
