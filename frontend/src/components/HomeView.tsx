import { useEffect, useState } from 'react'
import { fetchIndices, type MarketIndex } from '../api'
import { pct, trendClass } from '../format'

const num = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const signed = (n: number) => `${n > 0 ? '+' : ''}${num(n)}`

// 첫 응답 전 스켈레톤 칸 수 — 서버 INDICES 개수와 맞춘다
const SKELETON_COUNT = 6

// 메인 — 주요 지수·환율. 첫 응답 전에는 스켈레톤, 첫 호출이 실패하면 패널을 숨긴다. 60초마다 다시 읽는다 (서버도 60초 캐시)
export function HomeView() {
  const [indices, setIndices] = useState<MarketIndex[] | null>(null)

  useEffect(() => {
    const load = () => fetchIndices().then(setIndices, () => setIndices((cur) => cur ?? []))
    load()
    const timer = setInterval(load, 60_000)
    return () => clearInterval(timer)
  }, [])

  if (indices?.length === 0) return null
  return (
    <section className="panel">
      <h2>주요 지수</h2>
      <ul className="indices">
        {indices === null
          ? Array.from({ length: SKELETON_COUNT }, (_, k) => (
              <li key={k} className="index" aria-hidden>
                <span className="skeleton" style={{ width: '40%' }} />
                <span className="skeleton skeleton-lg" style={{ width: '70%' }} />
                <span className="skeleton" style={{ width: '55%' }} />
              </li>
            ))
          : indices.map((i) => {
              const diff = i.price !== null && i.prev_close ? i.price - i.prev_close : null
              return (
                <li key={i.name} className="index">
                  <div className="dim">{i.name}</div>
                  <strong className="num">{i.price === null ? '—' : num(i.price)}</strong>
                  <div className={`num ${diff === null ? 'dim' : trendClass(diff)}`}>
                    {diff === null ? '—' : `${signed(diff)} (${pct(diff / i.prev_close!)})`}
                  </div>
                </li>
              )
            })}
      </ul>
    </section>
  )
}
