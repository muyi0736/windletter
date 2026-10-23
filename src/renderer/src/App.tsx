import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useLauncher } from './store'
import { TitleBar } from './components/TitleBar'
import { ToastStack } from './components/ToastStack'
import { TaskDock } from './components/TaskDock'
import { ConsoleDrawer } from './components/ConsoleDrawer'
import { AccountModal } from './components/AccountModal'
import { VersionPicker } from './components/VersionPicker'
import { SplashScreen } from './components/SplashScreen'
import { Logo } from './components/visuals'
import { HomePage } from './pages/HomePage'
import { InstancesPage } from './pages/InstancesPage'
import { DownloadsPage } from './pages/DownloadsPage'
import { SettingsPage } from './pages/SettingsPage'
import { MorePage } from './pages/MorePage'

function CurrentPage() {
  const page = useLauncher((state) => state.page)
  switch (page) {
    case 'instances':
      return <InstancesPage />
    case 'downloads':
      return <DownloadsPage />
    case 'settings':
      return <SettingsPage />
    case 'more':
      return <MorePage />
    default:
      return <HomePage />
  }
}

export default function App() {
  const initialize = useLauncher((state) => state.initialize)
  const booted = useLauncher((state) => state.booted)
  const bootError = useLauncher((state) => state.bootError)
  const page = useLauncher((state) => state.page)
  const theme = useLauncher((state) => state.settings?.theme)
  const accent = useLauncher((state) => state.settings?.accent)
  const consoleOpen = useLauncher((state) => state.consoleOpen)
  const [minimumElapsed, setMinimumElapsed] = useState(false)
  const [splashLeaving, setSplashLeaving] = useState(false)
  const [splashDone, setSplashDone] = useState(false)
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  useEffect(() => {
    void initialize()
  }, [initialize])

  useEffect(() => {
    const timer = setTimeout(() => setMinimumElapsed(true), reduceMotion ? 220 : 900)
    return () => clearTimeout(timer)
  }, [reduceMotion])

  const splashReady = booted && minimumElapsed

  useEffect(() => {
    if (!splashReady || splashDone) return
    const hold = setTimeout(() => setSplashLeaving(true), reduceMotion ? 80 : 280)
    const finish = setTimeout(() => setSplashDone(true), reduceMotion ? 260 : 880)
    return () => {
      clearTimeout(hold)
      clearTimeout(finish)
    }
  }, [splashReady, splashDone, reduceMotion])

  useEffect(() => {
    if (!bootError) return
    setSplashLeaving(true)
    setSplashDone(true)
  }, [bootError])

  const showSplash = !splashDone && !bootError

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    if (theme) localStorage.setItem('ccl-theme', theme)
    const apply = () => {
      const dark = theme === 'dark' || ((!theme || theme === 'system') && media.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    }
    apply()
    if (!theme || theme === 'system') {
      media.addEventListener('change', apply)
      return () => media.removeEventListener('change', apply)
    }
    return undefined
  }, [theme])

  useEffect(() => {
    const next = accent ?? 'cyan'
    localStorage.setItem('ccl-accent', next)
    document.documentElement.dataset.accent = next
  }, [accent])

  return (
    <div className={`app-shell ${consoleOpen ? 'console-open' : ''}`}>
      {showSplash ? (
        <SplashScreen leaving={splashLeaving} ready={splashReady} />
      ) : (
        <>
          <TitleBar />

          {bootError ? (
            <main className="boot-screen boot-screen--error">
              <div className="boot-error-card">
                <Logo size={46} />
                <h2>启动器初始化失败</h2>
                <p>{bootError}</p>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => window.location.reload()}
                >
                  <RefreshCw size={15} />
                  重新加载
                </button>
              </div>
            </main>
          ) : (
            <main className="app-main">
              <div className="page-transition" key={page}>
                <CurrentPage />
              </div>
            </main>
          )}

          <TaskDock />
          <ConsoleDrawer />
          <AccountModal />
          <VersionPicker />
          <ToastStack />
        </>
      )}
    </div>
  )
}
