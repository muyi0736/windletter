import { useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { useLauncher } from './store'
import { TitleBar } from './components/TitleBar'
import { ToastStack } from './components/ToastStack'
import { TaskDock } from './components/TaskDock'
import { ConsoleDrawer } from './components/ConsoleDrawer'
import { AccountModal } from './components/AccountModal'
import { VersionPicker } from './components/VersionPicker'
import { Logo } from './components/visuals'
import { Spinner } from './components/ui'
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

  useEffect(() => {
    void initialize()
  }, [initialize])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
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
    document.documentElement.dataset.accent = accent ?? 'cyan'
  }, [accent])

  return (
    <div className={`app-shell ${consoleOpen ? 'console-open' : ''}`}>
      <TitleBar />

      {!booted ? (
        <main className="boot-screen">
          <div className="boot-brand">
            <Logo size={68} />
            <div>
              <h1>青川启动器</h1>
              <p>CyanCraft Launcher</p>
            </div>
          </div>
          <div className="boot-status">
            <Spinner size={16} />
            正在读取本机配置与账户信息…
          </div>
          <div className="boot-orbit" aria-hidden="true" />
        </main>
      ) : bootError ? (
        <main className="boot-screen boot-screen--error">
          <div className="boot-error-card">
            <Logo size={46} />
            <h2>启动器初始化失败</h2>
            <p>{bootError}</p>
            <button type="button" className="button button--primary" onClick={() => window.location.reload()}>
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
    </div>
  )
}
