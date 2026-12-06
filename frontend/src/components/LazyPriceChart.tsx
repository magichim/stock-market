import { lazy, Suspense, type ComponentProps } from 'react'
import type { PriceChart } from './PriceChart'

// recharts를 차트가 처음 그려질 때만 받는다 — PriceChart(+recharts)는 별도 청크라 목록·메인에서는 받지 않는다.
// 받는 동안은 차트와 같은 높이의 빈 영역(.price-chart)을 둬 레이아웃 점프를 막는다 (로딩 문구 없음)
const Chart = lazy(() => import('./PriceChart').then((m) => ({ default: m.PriceChart })))

export function LazyPriceChart(props: ComponentProps<typeof PriceChart>) {
  return (
    <Suspense fallback={<div className="price-chart" />}>
      <Chart {...props} />
    </Suspense>
  )
}
