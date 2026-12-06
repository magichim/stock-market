import { useEffect, useRef } from 'react'

// 알림 레이어 — 화면을 덮는 반투명 배경 위 안내 상자. 확인·배경 클릭·Esc로 닫는다
export function AlertLayer({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  const confirm = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    confirm.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="alert-layer" onClick={onClose}>
      <div className="alert-box" role="alertdialog" aria-modal="true" aria-labelledby="alert-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="alert-title">{title}</h2>
        <div className="alert-body">{children}</div>
        <button ref={confirm} className="btn btn-primary" onClick={onClose}>
          확인
        </button>
      </div>
    </div>
  )
}
