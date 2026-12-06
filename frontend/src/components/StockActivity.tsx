import { useEffect, useState } from 'react'
import { fetchAccount, fetchTrades, loginUrl, type Holding, type Trade } from '../api'
import { money, pct, trendClass } from '../format'

// 최근 거래를 몇 건까지 보여 줄지
const TRADE_LIMIT = 10

// 체결 시각 — "MM/DD HH:mm" (KST)
const tradeTime = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Seoul',
  })

// 종목 상세의 내 정보 — 선택한 계좌(기본·이벤트)에서 이 종목의 보유와 최근 거래(최대 TRADE_LIMIT건).
// PC는 왼쪽 요약 아래, 모바일은 차트 아래 (stock-detail.css). 비로그인이면 로그인 안내.
// 평가금액·손익은 실시간으로 바뀌는 현재가(price)로 다시 계산한다
export function StockActivity({
  symbol,
  loggedIn,
  event,
  accountName,
  price,
  currency,
  reload,
}: {
  symbol: string
  loggedIn: boolean
  event?: string // 이벤트 계좌 slug — 없으면 기본 계좌
  accountName: string
  price: number | null // 현재가 — 없으면 서버가 계산한 값
  currency: string
  reload: number // 바뀌면 다시 받는다 (상세에서 체결된 뒤)
}) {
  // 어느 종목·계좌의 것인지 함께 둔다 — 바뀐 직후에는 이전 값을 그리지 않는다
  const key = `${symbol}|${event ?? ''}`
  const [data, setData] = useState<{ key: string; holding: Holding | null; trades: Trade[] } | null>(null)
  const [message, setMessage] = useState<{ key: string; text: string } | null>(null)

  useEffect(() => {
    if (!loggedIn) return
    let alive = true
    Promise.all([fetchAccount(event), fetchTrades(event, { symbol, limit: TRADE_LIMIT })]).then(
      ([account, trades]) => {
        if (!alive) return
        setData({ key, holding: account.holdings.find((h) => h.symbol === symbol) ?? null, trades })
        setMessage(null)
      },
      (err) => alive && setMessage({ key, text: err instanceof Error ? err.message : '내 거래 정보를 불러오지 못했습니다.' }),
    )
    return () => {
      alive = false
    }
  }, [loggedIn, symbol, event, key, reload])

  if (!loggedIn) {
    return (
      <section className="panel stock-mine">
        <p className="stock-mine-login">로그인하고 이 종목을 매수해 보세요.</p>
        <a className="btn btn-primary" href={loginUrl()}>
          로그인
        </a>
      </section>
    )
  }
  const error = message?.key === key ? message.text : ''
  const current = data?.key === key ? data : null
  if (!current) return error ? <p className="notice stock-mine">{error}</p> : null

  const { holding, trades } = current
  // 평가금액·손익 — 현재가가 있으면 그것으로, 없으면 서버 값
  const now = price ?? holding?.price ?? null
  const value = holding && now !== null ? holding.quantity * now : (holding?.value ?? 0)
  const pnl = holding && now !== null ? (now - holding.avg_price) * holding.quantity : (holding?.pnl ?? 0)
  const cost = holding ? holding.avg_price * holding.quantity : 0

  return (
    <section className="panel stock-mine">
      {error && <p className="notice">{error}</p>}
      <div className="stock-mine-head">
        <h2>내 보유</h2>
        <span className="dim">{accountName}</span>
      </div>
      {holding ? (
        <dl className="stock-mine-holding">
          <dt>보유 수량</dt>
          <dd>{holding.quantity.toLocaleString('ko-KR')}주</dd>
          <dt>평균 단가</dt>
          <dd>{money(holding.avg_price, currency)}</dd>
          <dt>평가금액</dt>
          <dd>{money(value, currency)}</dd>
          <dt>평가손익</dt>
          <dd className={trendClass(pnl)}>
            {pnl > 0 ? '+' : ''}
            {money(pnl, currency)}
            {cost > 0 && ` (${pct(pnl / cost)})`}
          </dd>
        </dl>
      ) : (
        <p className="dim">보유하고 있지 않습니다.</p>
      )}

      <div className="stock-mine-head">
        <h2>최근 거래</h2>
        <span className="dim">최대 {TRADE_LIMIT}건</span>
      </div>
      {trades.length === 0 ? (
        <p className="dim">거래 내역이 없습니다.</p>
      ) : (
        <ul className="stock-mine-trades">
          {trades.map((t) => (
            <li key={t.id}>
              <span className="dim">{tradeTime(t.executed_at)}</span>
              <span className={t.side === 'buy' ? 'up' : 'down'}>{t.side === 'buy' ? '매수' : '매도'}</span>
              <span className="num">
                {t.quantity.toLocaleString('ko-KR')}주 · {money(t.price, t.currency)}
                {t.realized_pnl !== null && (
                  <span className={`stock-mine-pnl ${trendClass(t.realized_pnl)}`}>
                    {t.realized_pnl > 0 ? '+' : ''}
                    {money(t.realized_pnl, t.currency)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
