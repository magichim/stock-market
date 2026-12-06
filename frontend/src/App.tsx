import { useEffect, useState } from 'react'
import { ApiError, fetchEvents, fetchMe, logout, type StockEvent, type User } from './api'
import { AccountView } from './components/AccountView'
import { Header } from './components/Header'
import { HomeView } from './components/HomeView'
import { LeaderboardView } from './components/LeaderboardView'
import { ProfileView } from './components/ProfileView'
import { StockDetailView } from './components/StockDetailView'
import { StocksView } from './components/StocksView'

// 화면 — 메인(/)은 주요 지수, 종목은 국내·해외를 URL로 나눈다
export type Tab = 'home' | 'domestic' | 'overseas' | 'account' | 'leaderboard' | 'profile'
const PATHS: Record<Tab, string> = {
  home: '/',
  domestic: '/domestic',
  overseas: '/overseas',
  account: '/account',
  leaderboard: '/leaderboard',
  profile: '/profile',
}
// 종목 상세 — /stocks/{symbol}. 헤더에서는 국내 탭이 켜진다 (해외는 준비 중)
const STOCK_PATH = /^\/stocks\/([^/]+)$/
const symbolFromPath = () => {
  const m = STOCK_PATH.exec(window.location.pathname)
  return m ? decodeURIComponent(m[1]) : null
}
// URL 경로 → 화면. 모르는 경로는 메인 (서버는 모든 경로에 index.html을 준다)
const tabFromPath = (): Tab =>
  symbolFromPath()
    ? 'domestic'
    : ((Object.keys(PATHS) as Tab[]).find((t) => PATHS[t] === window.location.pathname) ?? 'home')

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<Tab>(tabFromPath)
  // 종목 상세로 보고 있는 종목 — 있으면 탭 화면 대신 상세를 그린다
  const [symbol, setSymbol] = useState(symbolFromPath)
  const [events, setEvents] = useState<StockEvent[]>([])
  // 거래할 계좌 — 빈 값이면 기본 계좌, 아니면 이벤트 slug
  const [event, setEvent] = useState('')

  useEffect(() => {
    // 세션이 거부됐을 때(401 — refresh도 실패)만 로그아웃 상태로. 네트워크 오류·5xx·요청 중단은 세션이 유효한지 알 수 없으므로 상태를 유지한다
    const loadMe = () =>
      fetchMe()
        .then(setUser)
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) setUser(null)
        })
        .finally(() => setLoading(false))
    loadMe()
    fetchEvents().then(setEvents, () => setEvents([]))
    // agisaja.com에서 로그인하고 뒤로가기로 bfcache 복원되면 JS가 다시 실행되지 않아 로그인 전 상태로 남는다 — 복원 때 세션을 다시 확인한다
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) loadMe()
    }
    // 뒤로·앞으로 가기
    const onPop = () => {
      setTab(tabFromPath())
      setSymbol(symbolFromPath())
    }
    window.addEventListener('pageshow', onShow)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('pageshow', onShow)
      window.removeEventListener('popstate', onPop)
    }
  }, [])

  const handleLogout = async () => {
    await logout()
    setUser(null)
  }

  // 화면 이동 — 다른 화면이면 URL도 바꾼다
  const go = (next: Tab) => {
    if (PATHS[next] !== window.location.pathname) window.history.pushState(null, '', PATHS[next])
    setTab(next)
    setSymbol(null)
  }
  // 종목 상세로 이동
  const openStock = (next: string) => {
    window.history.pushState(null, '', `/stocks/${encodeURIComponent(next)}`)
    setTab('domestic')
    setSymbol(next)
    window.scrollTo(0, 0)
  }

  return (
    <div className="app">
      <Header
        tab={tab}
        go={go}
        user={user}
        loading={loading}
        onLogout={handleLogout}
        onSearch={(hit) => openStock(hit.symbol)}
      />

      <main className="main">
        {user && events.length > 0 && tab !== 'leaderboard' && tab !== 'profile' && (
          <div className="account-select">
            <select value={event} onChange={(e) => setEvent(e.target.value)}>
              <option value="">기본 계좌</option>
              {events.map((e) => (
                <option key={e.slug} value={e.slug}>
                  {e.title}
                </option>
              ))}
            </select>
          </div>
        )}

        {symbol && (
          <StockDetailView
            symbol={symbol}
            loggedIn={!!user}
            event={event || undefined}
            accountName={events.find((e) => e.slug === event)?.title ?? '기본 계좌'}
          />
        )}
        {!symbol && tab === 'home' && <HomeView />}
        {/* 로그인 확인이 끝난 뒤 그린다 — 확인 중에 비로그인 모양으로 그렸다가 별이 생기며 밀리지 않게 */}
        {!symbol && tab === 'domestic' && !loading && (
          <StocksView domestic loggedIn={!!user} onOpen={openStock} />
        )}
        {/* 해외주식은 준비 중 — 다시 열 때는 <StocksView domestic={false} … />로 바꾼다 */}
        {!symbol && tab === 'overseas' && (
          <section className="panel">
            <h2>해외주식</h2>
            <p className="dim">해외주식은 준비 중입니다.</p>
          </section>
        )}
        {!symbol &&
          tab === 'account' &&
          (user ? <AccountView event={event || undefined} /> : <p className="dim">로그인하면 내 계좌를 볼 수 있습니다.</p>)}
        {!symbol && tab === 'leaderboard' && <LeaderboardView events={events} />}
        {!symbol &&
          tab === 'profile' &&
          !loading &&
          (user ? <ProfileView user={user} onChange={setUser} /> : <p className="dim">로그인하면 프로필을 바꿀 수 있습니다.</p>)}
      </main>
    </div>
  )
}
