import { useMemo, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Boxes,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Gamepad2,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal
} from 'lucide-react'
import type { InstanceSummary, JavaInfo } from '@shared/types'
import { useLauncher } from '../store'
import {
  cleanError,
  formatDate,
  formatMemory,
  greeting,
  loaderLabel,
  relativeTime,
  versionTypeLabel
} from '../lib/format'
import { Avatar, BlockIcon } from '../components/visuals'
import { ConfirmDialog, ProgressBar } from '../components/ui'

function pickJava(list: JavaInfo[], required: number | null, customPath: string | null): JavaInfo | null {
  if (customPath) {
    const custom = list.find((java) => java.path === customPath)
    if (custom) return custom
  }
  if (!required) return list[0] ?? null
  return (
    list.find((java) => java.major === required) ??
    (required === 8
      ? null
      : (list.filter((java) => java.major >= required).sort((a, b) => a.major - b.major)[0] ?? null))
  )
}

function instanceIcon(instance: InstanceSummary): ReactNode {
  return instance.iconUrl ? <img src={instance.iconUrl} alt="" loading="lazy" /> : <Boxes size={20} />
}

export function HomePage() {
  const settings = useLauncher((state) => state.settings)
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
  const managedVersions = useMemo(
    () => new Set(instances.filter((instance) => instance.loader !== 'vanilla').map((instance) => instance.versionId)),
    [instances]
  )
  const visibleInstalled = useMemo(
    () => installed.filter((version) => !managedVersions.has(version.id)),
    [installed, managedVersions]
  )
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

  const orderedInstances = instances
  const orderedInstalled = useMemo(
    () =>
      [...visibleInstalled].sort((a, b) => {
        if (a.id === selectedId) return -1
        if (b.id === selectedId) return 1
        return (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)
      }),
    [visibleInstalled, selectedId]
  )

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

  const targetLoader = selectedInstance?.loader ?? selected?.loader ?? null
  const targetLastPlayed = selectedInstance?.lastPlayed ?? selected?.lastPlayed ?? null
  const targetMeta = selectedInstance
    ? `Minecraft ${selectedInstance.gameVersion} · ${selectedInstance.modCount} 个模组 · ${relativeTime(selectedInstance.lastPlayed)}`
    : selected
      ? `Minecraft ${selected.id} · ${versionTypeLabel(selected.type)} · ${relativeTime(selected.lastPlayed)}`
      : '安装一个版本，或导入一个整合包'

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
          ? '离线或微软账户都可以启动'
          : !selected && !selectedInstance
            ? '从下载中心或实例页开始'
            : `${formatMemory(settings?.maxMemoryMb ?? 0)} 内存 · ${selectedInstance ? `Minecraft ${selectedInstance.gameVersion}` : selected?.id ?? ''}`

  const progressPercent = installTask ? installTask.progress : launchBusy ? (launch.progress ?? 0) : 0
  const targetStatus = running ? '运行中' : launchBusy ? '准备中' : installTask ? '安装中' : '就绪'

  const openExternalLauncher = () => {
    if (!settings?.externalLauncherPath) return
    void window.ccl.app.openPath(settings.externalLauncherPath).catch((error) => {
      toast('error', '无法打开外部正版启动器', cleanError(error))
    })
  }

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
    if (launchActive) {
      toast('info', '已有游戏正在运行', '请先结束当前进程')
      return
    }
    if (versionId !== selectedId) selectVersion(versionId)
    void startLaunch(versionId)
  }

  const handleQuickInstance = (instance: InstanceSummary) => {
    if (!account) {
      setAccountModalOpen(true)
      return
    }
    if (launchActive) {
      toast('info', '已有游戏正在运行', '请先结束当前进程')
      return
    }
    if (instance.id !== selectedInstanceId) selectInstance(instance.id)
    void startInstance(instance.id)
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

  const chooseTarget = () => {
    if (visibleInstalled.length || instances.length) setVersionPickerOpen(true)
    else setPage('downloads')
  }

  const focusIcon = selectedInstance ? (
    instanceIcon(selectedInstance)
  ) : selected ? (
    <BlockIcon version={selected} size={46} />
  ) : (
    <Gamepad2 size={24} />
  )

  const focusName = selectedInstance?.name ?? selected?.id ?? '选择一个世界'
  const focusMeta = selectedInstance
    ? `MINECRAFT ${selectedInstance.gameVersion} · ${(selectedInstance.loader === 'vanilla' ? 'VANILLA' : loaderLabel(selectedInstance.loader) ?? '').toUpperCase()} · ${selectedInstance.modCount} MODS`
    : selected
      ? `MINECRAFT ${selected.id.toUpperCase()} · ${(loaderLabel(selected.loader) ?? versionTypeLabel(selected.type)).toUpperCase()}`
      : 'NO TARGET SELECTED'

  return (
    <div className="page page--home">
      <header className="home-header">
        <div className="home-header-copy">
          <span className="eyebrow">Workspace / 启动</span>
          <h1>
            {greeting()}
            {account ? `，${account.name}` : '，旅人'}
          </h1>
          <p>
            从原版到整合包，今天想进入哪个世界？
            <span className="home-header-stats">
              {instances.length} 实例 · {visibleInstalled.length} 版本
            </span>
          </p>
        </div>
        <div className="home-header-actions">
          <button type="button" className="button button--soft" onClick={() => setPage('instances')}>
            <Boxes size={14} />
            实例
          </button>
          <button type="button" className="button button--primary" onClick={() => setPage('downloads')}>
            <Plus size={14} />
            安装版本
          </button>
        </div>
      </header>

      <div className="home-stage">
        <section className="focus-panel">
          <div className="focus-top">
            <span className="mono-label">Current target</span>
            <span
              className={`focus-status ${running ? 'is-live' : launchBusy || installTask ? 'is-busy' : ''}`}
            >
              {targetStatus}
            </span>
          </div>

          <div className="focus-identity">
            <div className="focus-icon">{focusIcon}</div>
            <div className="focus-name">
              <h2 title={focusName}>{focusName}</h2>
              <p>{focusMeta}</p>
            </div>
            <button type="button" className="focus-switch" onClick={chooseTarget}>
              切换目标
              <ChevronDown size={12} />
            </button>
          </div>

          <div className="focus-facts">
            <div>
              <span>加载器</span>
              <strong>{targetLoader ? loaderLabel(targetLoader) ?? targetLoader : '原版'}</strong>
            </div>
            <div>
              <span>内存</span>
              <strong>{formatMemory(settings?.maxMemoryMb ?? 0)}</strong>
            </div>
            <div className={javaWarning ? 'is-warning' : ''}>
              <span>Java</span>
              <strong>{javaText}</strong>
            </div>
            <div>
              <span>上次启动</span>
              <strong>{relativeTime(targetLastPlayed)}</strong>
            </div>
          </div>

          <button
            type="button"
            className={`launch-cta ${launchBusy || installTask ? 'is-busy' : ''} ${running ? 'is-running' : ''}`}
            onClick={handleLaunch}
            title={launchBusy ? '点击取消启动' : running ? '结束游戏进程' : undefined}
          >
            {(launchBusy || installTask) && (
              <span
                className="launch-cta-progress"
                style={{ width: `${Math.max(progressPercent, 4)}%` }}
              />
            )}
            <span className="launch-cta-copy">
              <strong>{launchLabel}</strong>
              <small>{launchSub}</small>
            </span>
            <span className="launch-cta-tail">
              {running ? (
                <>
                  结束
                  <Square size={13} fill="currentColor" />
                </>
              ) : launchBusy ? (
                <>
                  取消
                  <Square size={13} />
                </>
              ) : installTask ? (
                <>
                  查看
                  <ChevronRight size={14} />
                </>
              ) : (
                <>
                  启动
                  <Play size={13} fill="currentColor" />
                </>
              )}
            </span>
          </button>

          {launch.status === 'error' && launch.error ? (
            <div className="launch-error">
              <span>{launch.error}</span>
              <button type="button" className="link-button" onClick={() => openConsole('launch')}>
                查看日志
              </button>
            </div>
          ) : (
            <p className="launch-hint">
              {launchBusy
                ? '点击按钮可取消本次启动，已下载的文件会保留'
                : running
                  ? '关闭启动器不会结束游戏，可随时回到这里结束进程'
                  : installTask
                    ? '游戏文件准备完成后即可一键启动'
                    : account
                      ? `启动时自动检查 Java 与游戏文件完整性${targetLoader ? ` · ${loaderLabel(targetLoader) ?? targetLoader}` : ''}`
                      : '推荐登录微软正版账户，也可以使用离线账户'}
            </p>
          )}
        </section>

        <aside className="home-rail">
          <section className="rail-block">
            <div className="rail-head">
              <span className="mono-label">Account</span>
              <button type="button" onClick={() => setAccountModalOpen(true)}>
                管理
              </button>
            </div>
            {account ? (
              <button type="button" className="rail-account" onClick={() => setAccountModalOpen(true)}>
                <Avatar name={account.name} seed={account.uuid} size={32} />
                <span className="rail-account-copy">
                  <strong>{account.name}</strong>
                  <span>{account.type === 'microsoft' ? 'MICROSOFT' : 'OFFLINE'}</span>
                </span>
              </button>
            ) : (
              <div className="rail-empty">
                <span>还没有添加账户</span>
                <button type="button" className="link-button" onClick={() => setAccountModalOpen(true)}>
                  添加
                </button>
              </div>
            )}
          </section>

          <section className="rail-block">
            <div className="rail-head">
              <span className="mono-label">Latest release</span>
              <span className="mono-label">{latestEntry ? formatDate(latestEntry.releaseTime) : '—'}</span>
            </div>
            {latest ? (
              <>
                <div className="latest-line">
                  <div>
                    <strong>{latest}</strong>
                    <small>{latestInstalled ? '已安装' : latestTask ? `安装中 ${Math.round(latestTask.progress)}%` : '尚未安装'}</small>
                  </div>
                  <button
                    type="button"
                    className="button button--soft"
                    disabled={Boolean(latestTask)}
                    onClick={handleLatestAction}
                  >
                    {latestTask ? '安装中' : latestInstalled ? '使用' : '安装'}
                  </button>
                </div>
                {latestTask && (
                  <div className="latest-progress">
                    <ProgressBar percent={latestTask.progress} size="sm" />
                  </div>
                )}
              </>
            ) : (
              <div className="rail-empty">
                <span>正在同步版本列表</span>
              </div>
            )}
          </section>

          <section className="rail-block rail-links">
            <button type="button" onClick={() => openConsole('launch')}>
              <Terminal size={13} />
              运行日志
              <ArrowUpRight size={12} />
            </button>
            <button type="button" onClick={openFolder}>
              <FolderOpen size={13} />
              游戏目录
              <ArrowUpRight size={12} />
            </button>
            <button type="button" onClick={() => setPage('settings')}>
              <SlidersHorizontal size={13} />
              启动设置
              <ArrowUpRight size={12} />
            </button>
            {settings?.externalLauncherPath && (
              <button type="button" onClick={openExternalLauncher}>
                <ShieldCheck size={13} />
                外部正版登录
                <ArrowUpRight size={12} />
              </button>
            )}
          </section>
        </aside>
      </div>

      <section className="library-section">
        <div className="library-head">
          <div>
            <span className="mono-label">Library</span>
            <h2>库</h2>
          </div>
          <div className="library-head-actions">
            <button type="button" onClick={() => void refreshInstalled()} disabled={installedLoading}>
              <RefreshCw size={12} className={installedLoading ? 'spin' : ''} />
              刷新
            </button>
            <button type="button" onClick={() => setVersionPickerOpen(true)}>
              全部
            </button>
            <button type="button" onClick={() => void importModpack()}>
              导入 .mrpack
            </button>
          </div>
        </div>

        {orderedInstances.length > 0 && (
          <div className="library-group">
            <div className="library-group-head">
              <span>实例 / Instances</span>
              <span>{orderedInstances.length.toString().padStart(2, '0')}</span>
            </div>
            <div className="library-list">
              {orderedInstances.map((instance) => {
                const isSelected = instance.id === selectedInstanceId
                const isRunning = launchActive && launch.instanceId === instance.id
                return (
                  <article
                    key={instance.id}
                    className={`library-row ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => selectInstance(instance.id)}
                  >
                    <span className="library-row-icon">{instanceIcon(instance)}</span>
                    <span className="library-row-name">
                      <strong>{instance.name}</strong>
                      <small>
                        Minecraft {instance.gameVersion} · {instance.modCount} 个模组 ·{' '}
                        {loaderLabel(instance.loader) ?? '原版'}
                      </small>
                    </span>
                    <span className="library-row-meta">{relativeTime(instance.lastPlayed)}</span>
                    <span className="library-row-actions">
                      <button
                        type="button"
                        className="button button--soft button--xs"
                        disabled={launchActive}
                        onClick={(event) => {
                          event.stopPropagation()
                          if (isRunning) return
                          handleQuickInstance(instance)
                        }}
                      >
                        {isRunning ? <Square size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" />}
                        {isRunning ? '运行中' : '启动'}
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        title="打开实例目录"
                        onClick={(event) => {
                          event.stopPropagation()
                          void window.ccl.instances.openFolder(instance.id).catch((error) => {
                            toast('error', '无法打开实例目录', cleanError(error))
                          })
                        }}
                      >
                        <FolderOpen size={14} />
                      </button>
                      <ChevronRight size={13} className="library-row-tail" />
                    </span>
                  </article>
                )
              })}
            </div>
          </div>
        )}

        <div className="library-group">
          <div className="library-group-head">
            <span>版本 / Versions</span>
            <span>{orderedInstalled.length.toString().padStart(2, '0')}</span>
          </div>
          {orderedInstalled.length > 0 ? (
            <div className="library-list">
              {orderedInstalled.map((version) => {
                const isSelected = !selectedInstance && version.id === selectedId
                const isRunning = running && !launch.instanceId && launch.versionId === version.id
                const task = tasks.find(
                  (item) => item.kind === 'install' && item.versionId === version.id && item.status === 'running'
                )
                return (
                  <article
                    key={version.id}
                    className={`library-row ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => selectVersion(version.id)}
                  >
                    <span className="library-row-icon">
                      <BlockIcon version={version} size={32} />
                    </span>
                    <span className="library-row-name">
                      <strong>{version.id}</strong>
                      <small>
                        {versionTypeLabel(version.type)} · {loaderLabel(version.loader) ?? '原版'} ·{' '}
                        {version.javaMajor ? `Java ${version.javaMajor}` : 'Java 自动'}
                      </small>
                    </span>
                    <span className="library-row-meta">{relativeTime(version.lastPlayed)}</span>
                    <span className="library-row-actions">
                      {task ? (
                        <span className="mono-label">
                          {Math.round(task.progress)}%
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="button button--soft button--xs"
                          disabled={launchActive}
                          onClick={(event) => {
                            event.stopPropagation()
                            if (isRunning) return
                            handleQuickPlay(version.id)
                          }}
                        >
                          {isRunning ? <Square size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" />}
                          {isRunning ? '运行中' : '启动'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button"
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
                      <ChevronRight size={13} className="library-row-tail" />
                    </span>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="library-empty">
              还没有独立版本。
              <button type="button" onClick={() => setPage('downloads')}>
                前往下载中心
              </button>
            </div>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={stopOpen}
        title="结束游戏"
        message={
          <>
            确定要结束 <strong>{runningName}</strong> 吗？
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
