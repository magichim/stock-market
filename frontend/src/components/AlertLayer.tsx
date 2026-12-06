import { useEffect, useRef } from 'react'

// 알림 레이어 — 화면을 덮는 반투명 배경 위 안내 상자. 배경 클릭·Esc로 닫는다.
// action이 없으면 확인 버튼 하나, 있으면 취소 + action 버튼 (묻는 레이어). 처음 포커스는 첫 버튼(확인·취소)
export function AlertLayer({
  title,
  children,
  onClose,
  action,
}: {
  title: string
  children: React.ReactNode
  onClose: () => void
  action?: { label: string; className: string; disabled?: boolean; onClick: () => void }
}) {
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="alert-layer" onClick={onClose}>
      <div className="alert-box" role="alertdialog" aria-modal="true" aria-labelledby="alert-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="alert-title">{title}</h2>
        <div className="alert-body">{children}</div>
        <div className="alert-actions">
          {action ? (
            <>
              <button ref={first} className="btn btn-outline" onClick={onClose}>
                취소
              </button>
              <button className={`btn ${action.className}`} disabled={action.disabled} onClick={action.onClick}>
                {action.label}
              </button>
            </>
          ) : (
            <button ref={first} className="btn btn-primary" onClick={onClose}>
              확인
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
