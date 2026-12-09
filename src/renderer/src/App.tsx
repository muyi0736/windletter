import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { PackagePlus, RefreshCw } from 'lucide-react'
import { useLauncher } from './store'
import { applyAccent, applyTheme } from './lib/appearance'
import { TitleBar } from './components/TitleBar'
import { RhineTitleBar } from './components/RhineTitleBar'
import { CustomBackground } from './components/CustomBackground'
import { CommandPalette } from './components/CommandPalette'
import { ToastStack } from './components/ToastStack'
import { TaskDock } from './components/TaskDock'
import { RunningGameNotice } from './components/RunningGameNotice'
import { ConsoleDrawer } from './components/ConsoleDrawer'
import { PowerCountdownBanner } from './components/PowerCountdownBanner'
import { PresetCheckModal } from './components/PresetCheckModal'
import { SplashScreen } from './components/SplashScreen'
import { OnboardingGuide } from './components/OnboardingGuide'
import { TranslationMiniPanel } from './components/TranslationMiniPanel'
import { Logo } from './components/visuals'

const HomePage = lazy(() => import('./pages/HomePage').then((m) => ({ default: m.HomePage })))
const HomePageClassic = lazy(() =>
  import('./pages/HomePageClassic').then((m) => ({ default: m.HomePageClassic }))
)
const RhineHomePage = lazy(() =>
  import('./pages/RhineHomePage').then((m) => ({ default: m.RhineHomePage }))
)
const InstancesPage = lazy(() =>
  import('./pages/InstancesPage').then((m) => ({ default: m.InstancesPage }))
)
const ServersPage = lazy(() =>
  import('./pages/ServersPage').then((m) => ({ default: m.ServersPage }))
)
const DownloadsPage = lazy(() =>
  import('./pages/DownloadsPage').then((m) => ({ default: m.DownloadsPage }))
)
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
)
const MorePage = lazy(() => import('./pages/MorePage').then((m) => ({ default: m.MorePage })))
const FaultDoctorModal = lazy(() =>
  import('./components/FaultDoctorModal').then((m) => ({ default: m.FaultDoctorModal }))
)
const CrashAssistModal = lazy(() =>
  import('./components/CrashAssistModal').then((m) => ({ default: m.CrashAssistModal }))
)
const AccountModal = lazy(() =>
  import('./components/AccountModal').then((m) => ({ default: m.AccountModal }))
)
const VersionPicker = lazy(() =>
  import('./components/VersionPicker').then((m) => ({ default: m.VersionPicker }))
)
const PresetModsModal = lazy(() =>
  import('./components/PresetModsModal').then((m) => ({ default: m.PresetModsModal }))
)
const ManualPackModal = lazy(() =>
  import('./components/ManualPackModal').then((m) => ({ default: m.ManualPackModal }))
)
const JavaIssueModal = lazy(() =>
  import('./components/JavaIssueModal').then((m) => ({ default: m.JavaIssueModal }))
)

const EMPTY_BACKGROUNDS: string[] = []

function CurrentPage() {
  const page = useLauncher((state) => state.page)
  const uiPreset = useLauncher((state) => state.settings?.uiPreset ?? 'classic')
  const homeLayout = useLauncher((state) => state.settings?.homeLayout ?? 'simple')
  let content: ReactNode
  switch (page) {
    case 'instances':
      content = <InstancesPage />
      break
    case 'servers':
      content = <ServersPage />
      break
    case 'downloads':
      content = <DownloadsPage />
      break
    case 'settings':
      content = <SettingsPage />
      break
    case 'more':
      content = <MorePage />
      break
    default:
      content =
        uiPreset === 'lunar' ? (
          <RhineHomePage />
        ) : homeLayout === 'classic' ? (
          <HomePageClassic />
        ) : (
          <HomePage />
        )
  }
  return <Suspense fallback={<div className="page-loading">正在载入…</div>}>{content}</Suspense>
}

export default function App() {
  const initialize = useLauncher((state) => state.initialize)
  const booted = useLauncher((state) => state.booted)
  const bootError = useLauncher((state) => state.bootError)
  const page = useLauncher((state) => state.page)
  const theme = useLauncher((state) => state.settings?.theme)
  const accent = useLauncher((state) => state.settings?.accent)
  const uiPreset = useLauncher((state) => state.settings?.uiPreset ?? 'classic')
  const backgroundImages = useLauncher(
    (state) => state.settings?.backgroundImages ?? EMPTY_BACKGROUNDS
  )
  const backgroundIntervalSec = useLauncher((state) => state.settings?.backgroundIntervalSec ?? 30)
  const backgroundDim = useLauncher((state) => state.settings?.backgroundDim ?? 35)
  const backgroundBlur = useLauncher((state) => state.settings?.backgroundBlur ?? 0)
  const memorySaver = useLauncher((state) => state.settings?.memorySaver)
  const motion = useLauncher((state) => state.settings?.motion ?? 'system')
  const consoleOpen = useLauncher((state) => state.consoleOpen)
  const presetManagerOpen = useLauncher((state) => state.presetManagerOpen)
  const accountModalOpen = useLauncher((state) => state.accountModalOpen)
  const versionPickerOpen = useLauncher((state) => state.versionPickerOpen)
  const diagnosticTarget = useLauncher((state) => state.diagnosticTarget)
  const crashAssist = useLauncher((state) => state.crashAssist)
  const manualPack = useLauncher((state) => state.manualPack)
  const javaIssue = useLauncher((state) => state.javaIssue)
  const setPresetManagerOpen = useLauncher((state) => state.setPresetManagerOpen)
  const importLocalArchives = useLauncher((state) => state.importLocalArchives)
  const toast = useLauncher((state) => state.toast)
  const [minimumElapsed, setMinimumElapsed] = useState(false)
  const [splashLeaving, setSplashLeaving] = useState(false)
  const [splashDone, setSplashDone] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const reduceMotion =
    motion === 'reduced' ||
    (motion !== 'full' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  useEffect(() => {
    document.documentElement.dataset.motion = motion
  }, [motion])

  useEffect(() => {
    void initialize()
  }, [initialize])

  useEffect(() => {
    const timer = setTimeout(() => setMinimumElapsed(true), reduceMotion ? 220 : 500)
    return () => clearTimeout(timer)
  }, [reduceMotion])

  const splashReady = booted && minimumElapsed

  useEffect(() => {
    if (!splashReady || splashDone) return
    const hold = setTimeout(() => setSplashLeaving(true), reduceMotion ? 80 : 140)
    const finish = setTimeout(() => setSplashDone(true), reduceMotion ? 260 : 620)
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
    if (!theme) return undefined
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    applyTheme(theme)
    if (theme === 'system') {
      const apply = () => applyTheme(theme)
      media.addEventListener('change', apply)
      return () => media.removeEventListener('change', apply)
    }
    return undefined
  }, [theme])

  useEffect(() => {
    document.documentElement.dataset.memorySaver = memorySaver === false ? 'false' : 'true'
  }, [memorySaver])

  useEffect(() => {
    if (accent) applyAccent(accent)
  }, [accent])

  const hasCustomBackground = backgroundImages.length > 0

  useEffect(() => {
    document.documentElement.dataset.customBackground = hasCustomBackground ? 'true' : 'false'
    return () => {
      document.documentElement.dataset.customBackground = 'false'
    }
  }, [hasCustomBackground])

  useEffect(() => {
    const hasFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth.current += 1
      setDragging(true)
    }
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent) => {
      event.preventDefault()
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    }
    const onDrop = (event: DragEvent) => {
      event.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (files.length === 0) return
      const paths = files
        .map((file) => {
          try {
            return window.ccl.app.getPathForFile(file)
          } catch {
            return ''
          }
        })
        .filter(Boolean)
      const archives = paths.filter((path) => /\.(?:mrpack|zip)$/i.test(path))
      if (archives.length === 0) {
        toast('info', '只支持 .mrpack / .zip', '请拖入 Modrinth 整合包或包含 modrinth.index.json 的 zip')
        return
      }
      if (archives.length < paths.length) {
        toast(
          'info',
          `已忽略 ${paths.length - archives.length} 个不支持的文件`,
          '当前支持 .mrpack 和整合包 .zip'
        )
      }
      void importLocalArchives(archives)
    }
    const reset = () => {
      dragDepth.current = 0
      setDragging(false)
    }
    document.addEventListener('dragenter', onDragEnter)
    document.addEventListener('dragover', onDragOver)
    document.addEventListener('dragleave', onDragLeave)
    document.addEventListener('drop', onDrop)
    window.addEventListener('blur', reset)
    return () => {
      document.removeEventListener('dragenter', onDragEnter)
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('dragleave', onDragLeave)
      document.removeEventListener('drop', onDrop)
      window.removeEventListener('blur', reset)
    }
  }, [importLocalArchives, toast])

  const lunar = uiPreset === 'lunar'
  const bootContent = bootError ? (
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
  )

  return (
    <div
      className={`app-shell ${lunar ? 'rhine-app' : ''} ${consoleOpen ? 'console-open' : ''} ${
        hasCustomBackground ? 'has-custom-background' : ''
      }`}
      data-page={lunar ? page : undefined}
    >
      {hasCustomBackground && (lunar ? page === 'home' : true) && (
        <CustomBackground
          key={backgroundImages.join('\n')}
          images={backgroundImages}
          intervalSec={backgroundIntervalSec}
          dim={backgroundDim}
          blur={backgroundBlur}
        />
      )}
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <span className="drop-icon">
              <PackagePlus size={34} />
            </span>
            <strong>松开以导入整合包</strong>
            <span>.mrpack / 整合包 .zip · 支持一次拖入多个文件</span>
          </div>
        </div>
      )}
      {showSplash ? (
        <SplashScreen leaving={splashLeaving} ready={splashReady} />
      ) : (
        <>
          {lunar ? (
            <div className="rhine-frame">
              <RhineTitleBar />
              {bootContent}
            </div>
          ) : (
            <>
              <TitleBar />
              {bootContent}
            </>
          )}

          <CommandPalette />
          <RunningGameNotice />
          <TaskDock />
          <ConsoleDrawer />
          <PowerCountdownBanner />
          <PresetCheckModal />
          <OnboardingGuide />
          <Suspense fallback={null}>
            {manualPack && <ManualPackModal />}
            {javaIssue && <JavaIssueModal />}
            {diagnosticTarget && <FaultDoctorModal />}
            {crashAssist && <CrashAssistModal />}
            {accountModalOpen && <AccountModal />}
            {versionPickerOpen && <VersionPicker />}
            {presetManagerOpen && (
              <PresetModsModal open onClose={() => setPresetManagerOpen(false)} />
            )}
          </Suspense>
          <ToastStack />
        </>
      )}
    </div>
  )
}
