import { useRef, useState } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type MouseHandlerDataParam,
} from 'recharts'
import type { Tick } from '../api'
import { money } from '../format'

// 종목 가격 차트 — predict-market DailyChart와 같은 모양(recharts). recharts를 품으므로 LazyPriceChart로만 불러 별도 청크로 받는다.
// 높이는 CSS(.price-chart)로 제어한다. 시각은 브라우저 로컬 = KST로 본다

const PILL_WIDTH = 84 // 시간 라벨 폭 — "11/27 15:20" (위치 클램프용, .chart-time-pill과 같게)
const YAXIS_WIDTH = 64
// 선 색 — 등락과 무관한 중립색 (base.css --text-dim과 같은 값, SVG 속성이라 변수 대신 값으로)
const COLOR = '#6b7684'

const pad2 = (n: number) => String(n).padStart(2, '0')
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
const shortDate = (ts: string) => {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
// 호버 시간 라벨 — "MM/DD HH:mm"
const timeLabel = (d: Date) =>
  `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`

// y축 눈금 간격 — 범위를 4칸 안팎으로 나누는 1·2·2.5·5 × 10^k
const niceStep = (range: number) => {
  const raw = range / 4
  const mag = 10 ** Math.floor(Math.log10(raw))
  return ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag
}

interface Props {
  ticks: Tick[]
  currency: string
  live: boolean // 지금 거래 중 — 차트 끝에 물결 점을 표시한다
}

export function PriceChart({ ticks, currency, live }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [chartWidth, setChartWidth] = useState(0)
  // 마우스를 따라다니지 않고, 활성 포인트의 세로라인 상단에 고정되는 시간 라벨 좌표
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | undefined>(undefined)
  // 호버·터치 중인 포인트 index — 범례 값을 그 시점 값으로 보여준다 (없으면 마지막 값)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  const data = ticks.map((t) => ({ ts: t.t, price: t.price }))
  // 선을 그릴 수 없으면 차트와 같은 높이의 빈 영역만 둔다
  if (data.length < 2) return <div className="price-chart" />

  const color = COLOR
  const format = (v: number) => money(v, currency)

  // y 범위 — 최저·최고에 바짝 맞춰 작은 변화도 드러나게 하고, 경계를 눈금 간격의 배수로 스냅한다
  const prices = data.map((d) => d.price)
  const lo = Math.min(...prices)
  const hi = Math.max(...prices)
  const step = niceStep(hi - lo || Math.max(hi * 0.01, 1))
  const yMin = Math.floor(lo / step) * step
  const yMax = Math.max(Math.ceil(hi / step) * step, yMin + step)
  const yTicks = Array.from({ length: Math.round((yMax - yMin) / step) + 1 }, (_, i) => yMin + i * step)

  const axisColor = '#6b7684'
  const gridColor = '#e5e8eb'

  // x축에는 날짜만 — 날짜가 바뀌는 첫 포인트에만 눈금. 차트 폭에 들어가는 만큼만 표시
  const dayTicks = data
    .filter((d, i) => i === 0 || dayKey(new Date(d.ts)) !== dayKey(new Date(data[i - 1].ts)))
    .map((d) => d.ts)
  const LABEL_SPACE = 48 // "12/31" 라벨 하나가 차지하는 최소 가로 폭
  const maxLabels = Math.max(1, Math.floor((chartWidth - YAXIS_WIDTH) / LABEL_SPACE))
  const tickStep = Math.max(1, Math.ceil(dayTicks.length / maxLabels))
  const xTicks = dayTicks.filter((_, i) => i % tickStep === 0)

  // 활성 포인트 오른쪽에 가격 라벨 — 연한 배경으로 가독성 확보, 오른쪽 경계에 가까우면 왼쪽으로 반전
  const renderActiveDot = (props: unknown) => {
    const { cx, cy, payload } = props as { cx: number; cy: number; payload: { price: number } }
    const label = format(payload.price)
    const labelWidth = label.length * 7 + 12 // 대략적인 텍스트 폭 + 좌우 패딩
    const plotRight = (containerRef.current?.clientWidth ?? 0) - YAXIS_WIDTH
    const flip = plotRight > 0 && cx + 10 + labelWidth > plotRight
    const rectX = flip ? cx - 10 - labelWidth : cx + 10
    return (
      <g>
        <circle cx={cx} cy={cy} r={4} fill={color} />
        {/* 라벨 — 모바일에서는 CSS로 숨기고 점만 남긴다 (.chart-active-label) */}
        <g className="chart-active-label">
          <rect
            x={rectX}
            y={cy - 11}
            width={labelWidth}
            height={22}
            rx={6}
            fill="rgba(255, 255, 255, 0.88)"
            stroke="rgba(23, 33, 43, 0.12)"
            strokeWidth={1}
          />
          <text x={rectX + labelWidth / 2} y={cy + 4} textAnchor="middle" fill="#17212b" fontSize={12} fontWeight={700}>
            {label}
          </text>
        </g>
      </g>
    )
  }

  // 차트 끝(최신 가격) 포인트 — 거래 중일 때만 물결 애니메이션 점 (CSS: .chart-live-dot)
  const renderLiveDot = (props: unknown) => {
    const { cx, cy, index } = props as { cx: number; cy: number; index: number }
    if (index !== data.length - 1) return <g key={index} />
    return (
      <g key="live" className="chart-live-dot">
        <circle cx={cx} cy={cy} r={4} fill={color} className="chart-live-dot-ripple" />
        <circle cx={cx} cy={cy} r={4} fill={color} />
      </g>
    )
  }

  // 활성 포인트가 바뀔 때만 좌표 갱신 — 세로라인 상단 중앙에 고정
  const handleMouseMove = (state: MouseHandlerDataParam) => {
    if (state?.isTooltipActive && state.activeCoordinate) {
      const width = containerRef.current?.clientWidth ?? 0
      let x = state.activeCoordinate.x - PILL_WIDTH / 2
      x = Math.max(0, Math.min(x, width - YAXIS_WIDTH - PILL_WIDTH))
      setTooltipPos((prev) => (prev?.x === x ? prev : { x, y: 0 }))
      setActiveIndex(Number(state.activeTooltipIndex))
    } else {
      clearActive()
    }
  }
  const clearActive = () => {
    setTooltipPos(undefined)
    setActiveIndex(null)
  }

  // 범례 값 — 호버·터치 중이면 그 시점 가격, 아니면 마지막 가격
  const shown = (tooltipPos && activeIndex !== null && data[activeIndex]) || data[data.length - 1]

  return (
    <div className="price-chart">
      <div className="chart-head">
        <ul className="chart-legend">
          <li>
            <span className="chart-legend-dot" style={{ background: color }} />
            가격
            <strong>{format(shown.price)}</strong>
          </li>
        </ul>
        <h3 className="chart-title">최근 2일</h3>
      </div>
      <div className="chart-body" ref={containerRef}>
        <ResponsiveContainer width="100%" height="100%" onResize={(w) => setChartWidth(w)}>
          <AreaChart
            data={data}
            margin={{ top: 26, right: 4, bottom: 0, left: 12 }}
            accessibilityLayer={false}
            onMouseMove={handleMouseMove}
            onMouseLeave={clearActive}
            onTouchMove={handleMouseMove}
          >
            <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="ts"
              ticks={xTicks}
              interval={0}
              tickFormatter={shortDate}
              tick={{ fill: axisColor, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              orientation="right"
              width={YAXIS_WIDTH}
              domain={[yMin, yMax]}
              ticks={yTicks}
              tickFormatter={(v: number) => v.toLocaleString(currency === 'KRW' ? 'ko-KR' : 'en-US')}
              tick={{ fill: axisColor, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            {/* 터치 해제 후에도 recharts가 툴팁을 활성으로 유지하므로, 고정 좌표(tooltipPos)가 있을 때만 표시되도록 완전히 제어한다 */}
            <Tooltip
              position={tooltipPos}
              active={tooltipPos !== undefined}
              isAnimationActive={false}
              wrapperStyle={{ zIndex: 1 }}
              cursor={{ stroke: axisColor, strokeDasharray: '3 3' }}
              content={({ active, label }) =>
                active && tooltipPos && typeof label === 'string' ? (
                  <div className="chart-time-pill">{timeLabel(new Date(label))}</div>
                ) : null
              }
            />
            <Area
              type="linear"
              dataKey="price"
              name="가격"
              stroke={color}
              strokeWidth={2.5}
              fill="none"
              dot={live ? renderLiveDot : false}
              activeDot={renderActiveDot}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
