import { useEffect, useState } from 'react'
import { ApiError, fetchEvents, fetchMe, logout, type StockEvent, type StockHit, type User } from './api'
import { AccountView } from './components/AccountView'
import { Header } from './components/Header'
import { HomeView } from './components/HomeView'
import { LeaderboardView } from './components/LeaderboardView'
import { StocksView } from './components/StocksView'

// 화면 — 메인(/)은 주요 지수, 종목은 국내·해외를 URL로 나눈다
export type Tab = 'home' | 'domestic' | 'overseas' | 'account' | 'leaderboard'
const PATHS: Record<Tab, string> = {
  home: '/',
  domestic: '/domestic',
  overseas: '/overseas',
  account: '/account',
  leaderboard: '/leaderboard',
}
// URL 경로 → 화면. 모르는 경로는 메인 (서버는 모든 경로에 index.html을 준다)
const tabFromPath = () =>
  (Object.keys(PATHS) as Tab[]).find((t) => PATHS[t] === window.location.pathname) ?? 'home'

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<Tab>(tabFromPath)
  const [events, setEvents] = useState<StockEvent[]>([])
  // 거래할 계좌 — 빈 값이면 기본 계좌, 아니면 이벤트 slug
  const [event, setEvent] = useState('')
  // 검색에서 고른 종목 — 매번 새 객체라 같은 종목을 다시 골라도 이동한다
  const [focus, setFocus] = useState<StockHit | null>(null)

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
    const onPop = () => setTab(tabFromPath())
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
  }
  // 검색 결과 선택 — 국내(KRW)·해외 종목 화면으로 가서 그 종목으로 스크롤
  const goToStock = (hit: StockHit) => {
    go(hit.currency === 'KRW' ? 'domestic' : 'overseas')
    setFocus({ ...hit })
  }

  return (
    <div className="app">
      <Header tab={tab} go={go} user={user} loading={loading} onLogout={handleLogout} onSearch={goToStock} />

      <main className="main">
        {user && events.length > 0 && tab !== 'leaderboard' && (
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

        {tab === 'home' && <HomeView />}
        {/* 로그인 확인이 끝난 뒤 그린다 — 확인 중에 비로그인 모양으로 그렸다가 별이 생기며 밀리지 않게 */}
        {tab === 'domestic' && !loading && <StocksView domestic loggedIn={!!user} focus={focus} />}
        {/* 해외주식은 준비 중 — 다시 열 때는 <StocksView domestic={false} … />로 바꾼다 */}
        {tab === 'overseas' && (
          <section className="panel">
            <h2>해외주식</h2>
            <p className="dim">해외주식은 준비 중입니다.</p>
          </section>
        )}
        {tab === 'account' &&
          (user ? <AccountView event={event || undefined} /> : <p className="dim">로그인하면 내 계좌를 볼 수 있습니다.</p>)}
        {tab === 'leaderboard' && <LeaderboardView events={events} />}
      </main>
    </div>
  )
}
