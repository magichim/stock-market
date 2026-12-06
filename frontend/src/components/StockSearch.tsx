import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { searchStocks, type StockHit } from '../api'
import { money } from '../format'
import { StockLogo } from './StockLogo'

const DEBOUNCE_MS = 250

// 헤더 종목 검색 — 입력이 멈추면 검색 API를 호출하고, 결과를 입력창 아래 목록으로 보여준다.
// 모바일(768px 이하)은 돋보기 버튼만 두고, 누르면 화면 전체를 덮는 검색 화면(full)을 연다
export function StockSearch({ onSelect }: { onSelect: (hit: StockHit) => void }) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<StockHit[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // 모바일 전체 화면 검색이 열려 있는지
  const [full, setFull] = useState(false)

  // 디바운스 — 입력이 바뀌면 이전 타이머·요청을 취소하고 다시 기다린다
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits([])
      return
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      searchStocks(q, ctrl.signal)
        .then((r) => {
          setHits(r)
          setActive(0)
        })
        .catch(() => {}) // 취소·실패는 이전 결과를 유지
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [query])

  // 바깥을 누르면 목록을 닫는다
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  // 전체 화면 검색 중에는 뒤 페이지를 고정한다 — body를 지금 스크롤 위치 그대로 fixed로 묶어
  // iOS Safari가 키보드를 올리며 페이지를 스크롤할 여지를 없앤다. 닫으면 원래 위치로 돌아간다
  useEffect(() => {
    if (!full) return
    const y = window.scrollY
    const body = document.body.style
    Object.assign(body, { position: 'fixed', top: `-${y}px`, left: '0', right: '0' })
    return () => {
      Object.assign(body, { position: '', top: '', left: '', right: '' })
      window.scrollTo({ top: y, behavior: 'instant' })
    }
  }, [full])

  // 검색 화면을 보이는 영역(키보드 위)에 맞춘다 — 키보드가 올라와도 목록 끝까지 스크롤할 수 있게
  useEffect(() => {
    const vv = window.visualViewport
    const box = boxRef.current
    if (!full || !vv || !box) return
    const fit = () => {
      box.style.top = `${vv.offsetTop}px`
      box.style.height = `${vv.height}px`
    }
    fit()
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
    return () => {
      vv.removeEventListener('resize', fit)
      vv.removeEventListener('scroll', fit)
      box.style.top = ''
      box.style.height = ''
    }
  }, [full])

  // 누른 순간 바로 그려 포커스한다 — 모바일 키보드는 터치 이벤트 안에서 포커스해야 열린다
  const openFull = () => {
    flushSync(() => setFull(true))
    inputRef.current?.focus()
  }
  // 닫으면 입력·결과를 비운다
  const closeFull = () => {
    setFull(false)
    setOpen(false)
    setQuery('')
    setHits([])
  }

  const select = (hit: StockHit) => {
    onSelect(hit)
    closeFull()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (i + step + hits.length) % Math.max(hits.length, 1))
    } else if (e.key === 'Enter' && hits[active]) {
      select(hits[active])
    }
  }

  return (
    <div className={full ? 'search full' : 'search'} ref={boxRef}>
      {/* 모바일 — 돋보기 버튼 (PC에서는 숨김) */}
      <button className="search-icon search-open" aria-label="종목 검색" onClick={openFull}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
      </button>
      <div className="search-bar">
        <input
          ref={inputRef}
          type="search"
          placeholder="종목명·코드 검색"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {/* 전체 화면 검색 닫기 (PC에서는 숨김) */}
        <button className="search-icon search-close" aria-label="검색 닫기" onClick={closeFull}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {open && query.trim() && (
        <ul className="search-results">
          {hits.length === 0 ? (
            <li className="search-empty">검색 결과가 없습니다.</li>
          ) : (
            hits.map((h, i) => (
              <li key={h.symbol}>
                <button
                  className={i === active ? 'active' : ''}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => select(h)}
                >
                  <StockLogo symbol={h.symbol} name={h.name} size={32} />
                  <span className="search-name">
                    <strong>{h.name}</strong>
                    <span className="dim">
                      {h.symbol} · {h.market}
                    </span>
                  </span>
                  <span className="num">{h.price === null ? '—' : money(h.price, h.currency)}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
