// 관심 종목 토글(별) — 종목 목록(StocksView)·상세(StockDetailView)가 함께 쓴다. 모양은 stocks.css의 .watch-toggle
export function WatchToggle({
  name,
  watched,
  disabled,
  onClick,
}: {
  name: string
  watched: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      className={watched ? 'watch-toggle active' : 'watch-toggle'}
      aria-pressed={watched}
      aria-label={`${name} 관심 종목 ${watched ? '해제' : '추가'}`}
      disabled={disabled}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2.8l2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.4l-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z" />
      </svg>
    </button>
  )
}
