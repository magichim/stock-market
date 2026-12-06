import { useEffect, useState } from 'react'
import { loginUrl, type StockHit, type User } from '../api'
import type { Tab } from '../App'
import { StockSearch } from './StockSearch'

// 윗줄 메뉴 — PC는 헤더 네비게이션, 768px 이하는 오른쪽 드롭다운 안에 같은 버튼을 둔다
const TABS: { key: Tab; label: string }[] = [
  { key: 'account', label: '내 계좌' },
  { key: 'leaderboard', label: '리더보드' },
]
// 아랫줄(서브 헤더) — 국내·해외 종목 화면
const MARKETS: { key: Tab; label: string }[] = [
  { key: 'domestic', label: '국내주식' },
  { key: 'overseas', label: '해외주식' },
]

// 헤더 — 로고·메뉴·검색·사용자(윗줄) + 국내·해외 종목 이동(아랫줄). 모든 화면에 같은 모양
export function Header({
  tab,
  go,
  user,
  loading,
  onLogout,
  onSearch,
}: {
  tab: Tab
  go: (tab: Tab) => void
  user: User | null
  loading: boolean
  onLogout: () => void
  onSearch: (hit: StockHit) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)

  // 사용자 드롭다운 — header-actions 밖을 누르면 닫힌다
  useEffect(() => {
    if (!menuOpen) return
    const close = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.header-actions')) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menuOpen])

  const name = user ? (user.display_name ?? user.username) : ''
  const navButtons = (items: { key: Tab; label: string }[]) =>
    items.map((t) => (
      <button
        key={t.key}
        className={t.key === tab ? 'active' : ''}
        onClick={() => {
          go(t.key) // 같은 탭이어도 부른다 — 종목 상세(국내 탭이 켜져 있음)에서 목록으로 돌아간다
          setMenuOpen(false)
        }}
      >
        {t.label}
      </button>
    ))
  const tabButtons = navButtons(TABS)
  const toggleMenu = () => setMenuOpen((open) => !open)

  return (
    <header className="header">
      <div className="header-inner">
        <a className="logo" href="/">
          AGI<span className="logo-accent">SAJA</span>
          <span className="logo-sub">Stock</span>
        </a>
        <nav className="nav">{tabButtons}</nav>
        <StockSearch onSelect={onSearch} />
        <div className="header-actions">
          {loading ? null : (
            <>
              {user ? (
                // 사용자(아바타·이름)를 누르면 드롭다운이 열린다 — PC는 프로필·로그아웃, 모바일은 탭 + 프로필·로그아웃
                <button className="header-user" aria-expanded={menuOpen} onClick={toggleMenu}>
                  <span className="header-avatar">
                    {user.avatar_url ? <img src={user.avatar_url} alt="" /> : name.slice(0, 1)}
                  </span>
                  <span className="header-user-name">{name}</span>
                </button>
              ) : (
                <>
                  <a className="btn btn-primary" href={loginUrl()}>
                    로그인
                  </a>
                  {/* 비로그인 모바일 — 탭을 열 메뉴 버튼 (PC에서는 숨김) */}
                  <button className="menu-toggle" aria-label="메뉴" aria-expanded={menuOpen} onClick={toggleMenu}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M4 6h16M4 12h16M4 18h16" />
                    </svg>
                  </button>
                </>
              )}
              {menuOpen && (
                <div className="menu">
                  <div className="menu-tabs">{tabButtons}</div>
                  {user && (
                    <button
                      className={tab === 'profile' ? 'active' : ''}
                      onClick={() => {
                        setMenuOpen(false)
                        go('profile')
                      }}
                    >
                      프로필
                    </button>
                  )}
                  {user && (
                    <button
                      onClick={() => {
                        setMenuOpen(false)
                        onLogout()
                      }}
                    >
                      로그아웃
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <nav className="market-nav">{navButtons(MARKETS)}</nav>
    </header>
  )
}
