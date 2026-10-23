import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  Coffee,
  Download,
  FolderOpen,
  Gamepad2,
  Layers,
  MemoryStick,
  PackagePlus,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  UserPlus
} from 'lucide-react'
import { useLauncher } from '../store'
import {
  cleanError,
  formatDate,
  formatMemory,
  greeting,
  javaRequirement,
  loaderKind,
  loaderLabel,
  relativeTime,
  versionTypeKind,
  versionTypeLabel
} from '../lib/format'
import { Badge, ConfirmDialog, IconButton, ProgressBar, Spinner } from '../components/ui'
import { Avatar, BlockIcon, HeroArt } from '../components/visuals'
import type { JavaInfo } from '@shared/types'

function pickJava(list: JavaInfo[], required: number | null, customPath: string | null): JavaInfo | null {
  if (customPath) {
    const custom = list.find((java) => java.path === customPath)
    if (custom) return custom
  }
  if (!required) return list[0] ?? null
  return (
    list.find((java) => java.major === required) ??
    (required === 8 ? null : (list.filter((java) => java.major >= required).sort((a, b) => a.major - b.major)[0] ?? null))
  )
}

export function HomePage() {
  const settings = useLauncher((state) => state.settings)
  const appInfo = useLauncher((state) => state.appInfo)
  const accounts = useLauncher((state) => state.accounts)
  const installed = useLauncher((state) => state.installed)
  const instances = useLauncher((state) => state.instances)
  const installedLoading = useLauncher((state) => state.installedLoading)
  const selectedId = useLauncher((state) => state.selectedVersionId)
  const selectedInstanceId = useLauncher((state) => state.selectedInstanceId)
  const javaList = useLauncher((state) => state.javaList)
  const tasks = useLauncher((state) => state.tasks)
  const launch = useLauncher((state) => state.launch)
  const manifest = useLauncher((state) => state.manifest)
  const setPage = useLauncher((state) => state.setPage)
  const setAccountModalOpen = useLauncher((state) => state.setAccountModalOpen)
  const setVersionPickerOpen = useLauncher((state) => state.setVersionPickerOpen)
  const startLaunch = useLauncher((state) => state.startLaunch)
  const startInstance = useLauncher((state) => state.startInstance)
  const cancelLaunch = useLauncher((state) => state.cancelLaunch)
  const stopGame = useLauncher((state) => state.stopGame)
  const selectVersion = useLauncher((state) => state.selectVersion)
  const selectInstance = useLauncher((state) => state.selectInstance)
  const refreshInstalled = useLauncher((state) => state.refreshInstalled)
  const installVersion = useLauncher((state) => state.installVersion)
  const importModpack = useLauncher((state) => state.importModpack)
  const openConsole = useLauncher((state) => state.openConsole)
  const toast = useLauncher((state) => state.toast)

  const [stopOpen, setStopOpen] = useState(false)
  const [stopping, setStopping] = useState(false)

  const account = accounts.accounts.find((item) => item.id === accounts.activeId) ?? null
  const selectedInstance = instances.find((instance) => instance.id === selectedInstanceId) ?? null
  const instanceVersionIds = new Set(
    instances.filter((instance) => instance.loader !== 'vanilla').map((instance) => instance.versionId)
  )
  const visibleInstalled = installed.filter((version) => !instanceVersionIds.has(version.id))
  const selected =
    visibleInstalled.find((version) => version.id === selectedId && !selectedInstance) ?? null
  const installTask = selectedInstance
    ? undefined
    : tasks.find(
        (task) => task.kind === 'install' && task.versionId === selectedId && task.status === 'running'
      )
  const launchBusy = launch.status === 'preparing' || launch.status === 'starting'
  const running = launch.status === 'running'
  const launchActive = launchBusy || running
  const targetJavaMajor = selectedInstance?.javaMajor ?? selected?.javaMajor ?? null
  const java = pickJava(javaList, targetJavaMajor, settings?.javaPath ?? null)

  const latest = manifest?.latest.release ?? null
  const latestInstalled = latest ? installed.some((version) => version.id === latest) : false
  const latestEntry = manifest?.versions.find((version) => version.id === latest) ?? null
  const latestTask = latest
    ? tasks.find((task) => task.kind === 'install' && task.versionId === latest && task.status === 'running')
    : undefined

  const orderedInstalled = useMemo(() => {
    return [...visibleInstalled].sort((a, b) => {
      if (a.id === selectedId) return -1
      if (b.id === selectedId) return 1
      return (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)
    })
  }, [visibleInstalled, selectedId])

  const javaText = targetJavaMajor
    ? java
      ? `Java ${java.major}`
      : settings?.autoJava
        ? '自动准备'
        : `缺少 Java ${targetJavaMajor}`
    : java
      ? `Java ${java.major}`
      : '检测中'
  const javaWarning = Boolean(targetJavaMajor && !java && !settings?.autoJava)

  const openFolder = () => {
    if (selectedInstance) {
      void window.ccl.instances.openFolder(selectedInstance.id).catch((error) => {
        toast('error', '无法打开实例目录', cleanError(error))
      })
      return
    }
    if (!settings?.gameDir) return
    void window.ccl.app.openPath(settings.gameDir).catch((error) => {
      toast('error', '无法打开游戏目录', cleanError(error))
    })
  }

  const handleLaunch = () => {
    if (installTask) {
      setPage('downloads')
      return
    }
    if (launchBusy) {
      void cancelLaunch()
      return
    }
    if (running) {
      setStopOpen(true)
      return
    }
    if (!account) {
      setAccountModalOpen(true)
      return
    }
    if (selectedInstance) {
      void startInstance(selectedInstance.id)
      return
    }
    if (!selected) {
      setPage(instances.length ? 'instances' : 'downloads')
      return
    }
    void startLaunch(selected.id)
  }

  const handleStop = async () => {
    setStopping(true)
    await stopGame()
    setStopping(false)
    setStopOpen(false)
  }

  const handleQuickPlay = (versionId: string) => {
    if (!account) {
      setAccountModalOpen(true)
      return
    }
    if (launchBusy || running) return
    if (versionId !== selectedId) selectVersion(versionId)
    void startLaunch(versionId)
  }

  const handleLatestAction = () => {
    if (!latest) return
    if (latestInstalled) {
      selectVersion(latest)
      toast('info', `已切换至 Minecraft ${latest}`)
      return
    }
    void installVersion(latest)
  }

  const runningName = launch.instanceId
    ? instances.find((instance) => instance.id === launch.instanceId)?.name
    : launch.versionId
      ? `Minecraft ${launch.versionId}`
      : '游戏'

  const launchLabel = installTask
    ? '正在安装游戏文件'
    : launchBusy
      ? launch.stage || '正在准备游戏'
      : running
        ? '结束游戏'
        : !account
          ? '添加账户后启动'
          : !selected && !selectedInstance
            ? instances.length
              ? '选择一个实例'
              : '获取一个游戏版本'
            : '启动游戏'

  const launchSub = installTask
    ? `${installTask.stage} · ${Math.round(installTask.progress)}%`
    : launchBusy
      ? `${launch.message || '正在检查启动环境'} · ${Math.round(launch.progress ?? 0)}%`
      : running
        ? `${runningName} 正在运行${launch.pid ? ` · PID ${launch.pid}` : ''}`
        : !account
          ? '离线账户或微软账户均可用'
          : !selected && !selectedInstance
            ? instances.length
              ? '前往实例页选择或导入整合包'
              : '前往下载中心安装游戏'
            : `${formatMemory(settings?.maxMemoryMb ?? 0)} 内存 · ${
                selectedInstance
                  ? `Minecraft ${selectedInstance.gameVersion}`
                  : selected?.id ?? ''
              }`

  const progressPercent = installTask ? installTask.progress : launchBusy ? (launch.progress ?? 0) : 0

  return (
    <div className="page page--home">
      <aside className="launch-column">
        <section className="launch-panel card">
          <div className="launch-panel-head">
            <div>
              <span className="panel-eyebrow">MINECRAFT JAVA EDITION</span>
              <h2>启动游戏</h2>
            </div>
            <span
              className={`launch-status-pill ${running ? 'is-running' : launchBusy || installTask ? 'is-busy' : 'is-ready'}`}
            >
              <span className="status-dot" />
              {running ? '运行中' : launchBusy ? '启动中' : installTask ? '安装中' : '准备就绪'}
            </span>
          </div>

          <button type="button" className={`account-row ${account ? '' : 'is-empty'}`} onClick={() => setAccountModalOpen(true)}>
            {account ? (
              <Avatar name={account.name} seed={account.uuid} size={38} />
            ) : (
              <span className="account-row-empty-icon">
                <UserPlus size={17} />
              </span>
            )}
            <span className="account-row-copy">
              <strong>{account?.name ?? '添加一个账户'}</strong>
              <span>{account ? (account.type === 'microsoft' ? '微软正版账户' : '离线账户') : '开始前需要一个玩家身份'}</span>
            </span>
            <span className="row-tail">
              管理
              <ChevronRight size={13} />
            </span>
          </button>

          <button
            type="button"
            className={`version-row ${selected || selectedInstance ? '' : 'is-empty'}`}
            onClick={() => {
              if (visibleInstalled.length || instances.length) setVersionPickerOpen(true)
              else setPage('downloads')
            }}
          >
            {selectedInstance ? (
              <span className="instance-row-icon">
                {selectedInstance.iconUrl ? (
                  <img src={selectedInstance.iconUrl} alt="" />
                ) : (
                  <Boxes size={22} />
                )}
              </span>
            ) : selected ? (
              <BlockIcon version={selected} size={44} />
            ) : (
              <span className="version-row-empty-icon">
                <Gamepad2 size={20} />
              </span>
            )}
            <span className="version-row-copy">
              <span className="version-row-name">
                {selectedInstance?.name ?? selected?.id ?? '选择版本或实例'}
                {selectedInstance && selectedInstance.loader !== 'vanilla' && (
                  <span className={`loader-tag loader-tag--${loaderKind(selectedInstance.loader)}`}>
                    {loaderLabel(selectedInstance.loader)}
                  </span>
                )}
                {!selectedInstance && selected?.loader && (
                  <span className={`loader-tag loader-tag--${loaderKind(selected.loader)}`}>
                    {loaderLabel(selected.loader)}
                  </span>
                )}
              </span>
              <span className="version-row-meta">
                {selectedInstance
                  ? `Minecraft ${selectedInstance.gameVersion} · ${selectedInstance.modCount} 个模组 · ${relativeTime(selectedInstance.lastPlayed)}`
                  : selected
                    ? `${versionTypeLabel(selected.type)} · ${relativeTime(selected.lastPlayed)}`
                    : visibleInstalled.length || instances.length
                      ? `已安装 ${visibleInstalled.length} 个版本 · ${instances.length} 个实例`
                      : '还没有安装任何版本'}
              </span>
            </span>
            <ChevronDown size={15} className="version-row-chevron" />
          </button>

          <div className="launch-facts">
            <div className="launch-fact">
              <MemoryStick size={14} />
              <span>内存</span>
              <strong>{formatMemory(settings?.maxMemoryMb ?? 0)}</strong>
            </div>
            <div className={`launch-fact ${javaWarning ? 'is-warning' : ''}`} title={java?.path ?? undefined}>
              <Coffee size={14} />
              <span>Java</span>
              <strong>{javaText}</strong>
            </div>
            <IconButton label="打开游戏目录" tone="soft" onClick={openFolder}>
              <FolderOpen size={15} />
            </IconButton>
          </div>

          <button
            type="button"
            className={`launch-button ${launchBusy || installTask ? 'is-busy' : ''} ${running ? 'is-running' : ''}`}
            onClick={handleLaunch}
            title={launchBusy ? '点击取消启动' : running ? '结束游戏进程' : undefined}
          >
            {(launchBusy || installTask) && (
              <span className="launch-button-progress" style={{ width: `${Math.max(progressPercent, 4)}%` }} />
            )}
            <span className="launch-button-main">
              <span className="launch-button-icon">
                {installTask || launchBusy ? (
                  <Spinner size={20} className="launch-spinner" />
                ) : running ? (
                  <Square size={18} fill="currentColor" />
                ) : !account ? (
                  <UserPlus size={20} />
                ) : !selected && !selectedInstance ? (
                  <Download size={20} />
                ) : (
                  <Play size={20} fill="currentColor" />
                )}
              </span>
              <span className="launch-button-copy">
                <strong>{launchLabel}</strong>
                <small>{launchSub}</small>
              </span>
              <span className="launch-button-tail">
                {running ? <Square size={14} /> : launchBusy ? <span className="launch-cancel-hint">取消</span> : <ChevronRight size={17} />}
              </span>
            </span>
          </button>

          {launch.status === 'error' && launch.error ? (
            <div className="launch-error">
              <AlertTriangle size={14} />
              <span title={launch.error}>{launch.error}</span>
              <button type="button" className="link-button" onClick={() => openConsole('launch')}>
                查看日志
              </button>
            </div>
          ) : (
            <p className="launch-hint">
              {launchBusy
                ? '点击按钮可取消本次启动，文件已下载的部分会被保留'
                : running
                  ? '关闭启动器不会结束游戏，可随时回到这里结束进程'
                  : installTask
                    ? '游戏文件准备完成后即可一键启动'
                    : account
                      ? '启动时会自动检查 Java 与游戏文件完整性'
                      : '推荐登录微软正版账户，也可以使用离线账户'}
            </p>
          )}
        </section>

        <section className="home-shortcuts card">
          <button type="button" onClick={() => setPage('downloads')}>
            <span className="shortcut-icon shortcut-icon--download">
              <Download size={17} />
            </span>
            <span>下载中心</span>
            <ChevronRight size={13} />
          </button>
          <button type="button" onClick={() => openConsole('launch')}>
            <span className="shortcut-icon shortcut-icon--terminal">
              <Terminal size={17} />
            </span>
            <span>运行日志</span>
            <ChevronRight size={13} />
          </button>
          <button type="button" onClick={() => setPage('settings')}>
            <span className="shortcut-icon shortcut-icon--settings">
              <SlidersHorizontal size={17} />
            </span>
            <span>启动设置</span>
            <ChevronRight size={13} />
          </button>
        </section>
      </aside>

      <section className="home-content">
        <div className="home-hero">
          <div className="home-hero-inner">
            <div className="home-hero-copy">
              <span className="hero-eyebrow">
                <Sparkles size={14} />
                {account ? `${greeting()}，${account.name}` : '欢迎来到青川启动器'}
              </span>
              <h1>
                方块之间，
                <br />
                <em>世界无限。</em>
              </h1>
              <p>管理你的每一个世界，从经典版本到最新正式版，准备就绪即可出发。</p>
              <div className="hero-chips">
                <span>
                  <Layers size={13} />
                  {visibleInstalled.length} 个版本
                </span>
                {instances.length > 0 && (
                  <span>
                    <Boxes size={13} />
                    {instances.length} 个实例
                  </span>
                )}
                <span>
                  <Coffee size={13} />
                  {javaList.length ? `${javaList.length} 个 Java` : '自动准备 Java'}
                </span>
                {latest && (
                  <span>
                    <Sparkles size={13} />
                    最新 {latest}
                  </span>
                )}
              </div>
            </div>
            <HeroArt />
            {manifest && latest && (
              <div className="hero-latest">
                <div className="hero-latest-copy">
                  <span>最新正式版</span>
                  <strong>{latest}</strong>
                  <small>{latestEntry ? formatDate(latestEntry.releaseTime) : '已同步版本列表'}</small>
                </div>
                <button
                  type="button"
                  className="hero-latest-action"
                  onClick={handleLatestAction}
                  disabled={Boolean(latestTask)}
                >
                  {latestTask ? (
                    <Spinner size={14} />
                  ) : latestInstalled ? (
                    <Check size={14} />
                  ) : (
                    <Download size={14} />
                  )}
                  {latestTask ? '安装中' : latestInstalled ? '使用' : '安装'}
                </button>
              </div>
            )}
          </div>
        </div>

        {latest && (
          <div className="update-strip">
            <span className={`update-strip-icon ${latestInstalled ? 'is-done' : ''}`}>
              {latestInstalled ? <Check size={15} /> : <Sparkles size={15} />}
            </span>
            <div className="update-strip-copy">
              <strong>{latestInstalled ? '已安装最新正式版' : `Minecraft ${latest} 已发布`}</strong>
              <span>
                {latestInstalled
                  ? '版本文件完整，可以直接开始游戏'
                  : latestTask
                    ? `正在下载 · ${Math.round(latestTask.progress)}%`
                    : '从下载中心获取最新正式版'}
              </span>
            </div>
            {!latestInstalled && latestTask && (
              <div className="update-strip-progress">
                <ProgressBar percent={latestTask.progress} size="sm" />
              </div>
            )}
            <button type="button" className="inline-action" onClick={handleLatestAction} disabled={Boolean(latestTask)}>
              {latestInstalled ? '设为当前' : latestTask ? '安装中' : '立即安装'}
              <ChevronRight size={13} />
            </button>
          </div>
        )}

        {instances.length > 0 && (
          <section className="home-instance-section">
            <div className="home-section-head">
              <div>
                <h2>我的整合包</h2>
                <p>共 {instances.length} 个实例，选择后从左侧启动</p>
              </div>
              <div className="home-section-actions">
                <button
                  type="button"
                  className="button button--soft button--sm"
                  onClick={() => void importModpack()}
                >
                  <PackagePlus size={14} />
                  导入 .mrpack
                </button>
                <button
                  type="button"
                  className="button button--primary button--sm"
                  onClick={() => setPage('instances')}
                >
                  <Boxes size={14} />
                  管理实例
                </button>
              </div>
            </div>
            <div className="home-instance-grid">
              {instances.slice(0, 4).map((instance) => {
                const isSelected = instance.id === selectedInstanceId
                const isRunning = launchActive && launch.instanceId === instance.id
                return (
                  <button
                    key={instance.id}
                    type="button"
                    className={`home-instance-card card ${isSelected ? 'is-selected' : ''} ${isRunning ? 'is-running' : ''}`}
                    onClick={() => selectInstance(instance.id)}
                  >
                    <span className="home-instance-icon">
                      {instance.iconUrl ? (
                        <img src={instance.iconUrl} alt="" loading="lazy" />
                      ) : (
                        <Boxes size={22} />
                      )}
                    </span>
                    <span className="home-instance-copy">
                      <strong>{instance.name}</strong>
                      <span>
                        Minecraft {instance.gameVersion} · {instance.modCount} 个模组 ·{' '}
                        {relativeTime(instance.lastPlayed)}
                      </span>
                    </span>
                    <span className="home-instance-tail">
                      {isRunning ? (
                        <Badge tone="success">运行中</Badge>
                      ) : isSelected ? (
                        <Badge tone="accent">当前</Badge>
                      ) : (
                        <ChevronRight size={15} />
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
            {instances.length > 4 && (
              <button type="button" className="home-instance-more" onClick={() => setPage('instances')}>
                查看全部 {instances.length} 个实例
                <ChevronRight size={13} />
              </button>
            )}
          </section>
        )}

        <div className="home-section-head">
          <div>
            <h2>我的版本</h2>
            <p>共 {visibleInstalled.length} 个版本，点击卡片切换当前版本</p>
          </div>
          <div className="home-section-actions">
            <IconButton
              label="刷新版本列表"
              tone="soft"
              disabled={installedLoading}
              onClick={() => void refreshInstalled()}
            >
              <RefreshCw size={15} className={installedLoading ? 'spin' : ''} />
            </IconButton>
            <button
              type="button"
              className="button button--soft button--sm"
              onClick={() => setVersionPickerOpen(true)}
              disabled={!visibleInstalled.length && !instances.length}
            >
              <Layers size={14} />
              全部版本
            </button>
            <button type="button" className="button button--primary button--sm" onClick={() => setPage('downloads')}>
              <Plus size={14} />
              添加版本
            </button>
          </div>
        </div>

        <div className="home-main-scroll">
          {visibleInstalled.length === 0 ? (
            <div className="home-empty card">
              <div className="home-empty-art">
                <Gamepad2 size={26} />
              </div>
              <div>
                <h3>{instances.length ? '还没有独立的原版版本' : '准备好开始第一次冒险了吗？'}</h3>
                <p>
                  {instances.length
                    ? '整合包实例已经就绪，也可以安装一个原版版本单独游玩。'
                    : '安装一个 Minecraft 版本，青川会帮你下载游戏文件、资源与 Java 运行环境。'}
                </p>
              </div>
              <button type="button" className="button button--primary" onClick={() => setPage('downloads')}>
                前往下载中心
                <ArrowRight size={15} />
              </button>
            </div>
          ) : (
            <div className="installed-grid">
              {orderedInstalled.map((version) => {
                const isSelected = !selectedInstance && version.id === selectedId
                const task = tasks.find(
                  (item) => item.kind === 'install' && item.versionId === version.id && item.status === 'running'
                )
                const isRunningVersion =
                  running && !launch.instanceId && launch.versionId === version.id
                return (
                  <article
                    key={version.id}
                    className={`installed-card card ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => selectVersion(version.id)}
                  >
                    <div className="installed-card-head">
                      <BlockIcon version={version} size={46} />
                      <div className="installed-card-title">
                        <strong title={version.id}>{version.id}</strong>
                        <div className="installed-card-tags">
                          <span className={`type-tag type-tag--${versionTypeKind(version.type)}`}>
                            {versionTypeLabel(version.type)}
                          </span>
                          {version.loader && (
                            <span className={`loader-tag loader-tag--${loaderKind(version.loader)}`}>
                              {loaderLabel(version.loader)}
                            </span>
                          )}
                        </div>
                      </div>
                      {isSelected && <Badge tone="accent">当前</Badge>}
                    </div>

                    <div className="installed-card-meta">
                      <span>
                        <Clock3 size={12} />
                        {relativeTime(version.lastPlayed)}
                      </span>
                      <span>
                        <Coffee size={12} />
                        {javaRequirement(version.javaMajor)}
                      </span>
                    </div>

                    {task ? (
                      <div className="installed-card-task">
                        <div>
                          <span>{task.stage}</span>
                          <strong>{Math.round(task.progress)}%</strong>
                        </div>
                        <ProgressBar percent={task.progress} size="sm" />
                      </div>
                    ) : (
                      <div className="installed-card-actions">
                        <button
                          type="button"
                          className={`installed-play ${isRunningVersion ? 'is-running' : ''}`}
                          disabled={launchBusy || running}
                          onClick={(event) => {
                            event.stopPropagation()
                            if (isRunningVersion) return
                            handleQuickPlay(version.id)
                          }}
                        >
                          {isRunningVersion ? (
                            <Square size={13} fill="currentColor" />
                          ) : (
                            <Play size={13} fill="currentColor" />
                          )}
                          {isRunningVersion ? '运行中' : '启动'}
                        </button>
                        <button
                          type="button"
                          className="installed-folder"
                          title="打开版本文件夹"
                          onClick={(event) => {
                            event.stopPropagation()
                            void window.ccl.versions.openFolder(version.id).catch((error) => {
                              toast('error', '无法打开版本文件夹', cleanError(error))
                            })
                          }}
                        >
                          <FolderOpen size={14} />
                        </button>
                        <ChevronRight size={14} className="installed-card-tail" />
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={stopOpen}
        title="结束游戏"
        message={
          <>
            确定要结束 <strong>Minecraft {launch.versionId ?? ''}</strong> 吗？
            <br />
            未保存的游戏进度可能会丢失。
          </>
        }
        confirmLabel="结束进程"
        danger
        busy={stopping}
        onConfirm={() => void handleStop()}
        onCancel={() => setStopOpen(false)}
      />
    </div>
  )
}
