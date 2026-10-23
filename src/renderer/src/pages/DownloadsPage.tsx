import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ChevronRight,
  Clock3,
  Download,
  Globe,
  HardDriveDownload,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X
} from 'lucide-react'
import type { DownloadSource, VersionSummary } from '@shared/types'
import { useLauncher } from '../store'
import { formatDate, formatSpeed, versionTypeKind, versionTypeLabel } from '../lib/format'
import {
  Badge,
  EmptyState,
  IconButton,
  ProgressBar,
  Segmented,
  Spinner
} from '../components/ui'
import { BlockIcon } from '../components/visuals'

type Category = 'release' | 'snapshot' | 'old' | 'all'

const CATEGORIES: { value: Category; label: string }[] = [
  { value: 'release', label: '正式版' },
  { value: 'snapshot', label: '快照' },
  { value: 'old', label: '远古版本' },
  { value: 'all', label: '全部' }
]

function categoryOf(version: VersionSummary): Category {
  if (version.type === 'snapshot') return 'snapshot'
  if (version.type === 'old_beta' || version.type === 'old_alpha') return 'old'
  return 'release'
}

export function DownloadsPage() {
  const settings = useLauncher((state) => state.settings)
  const manifest = useLauncher((state) => state.manifest)
  const manifestLoading = useLauncher((state) => state.manifestLoading)
  const manifestError = useLauncher((state) => state.manifestError)
  const installed = useLauncher((state) => state.installed)
  const selectedVersionId = useLauncher((state) => state.selectedVersionId)
  const tasks = useLauncher((state) => state.tasks)
  const accounts = useLauncher((state) => state.accounts)
  const launch = useLauncher((state) => state.launch)
  const loadManifest = useLauncher((state) => state.loadManifest)
  const patchSettings = useLauncher((state) => state.patchSettings)
  const installVersion = useLauncher((state) => state.installVersion)
  const cancelTask = useLauncher((state) => state.cancelTask)
  const startLaunch = useLauncher((state) => state.startLaunch)
  const selectVersion = useLauncher((state) => state.selectVersion)
  const setAccountModalOpen = useLauncher((state) => state.setAccountModalOpen)
  const toast = useLauncher((state) => state.toast)

  const [category, setCategory] = useState<Category>('release')
  const [query, setQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(60)

  const source = settings?.source ?? 'mirror'
  const installedIds = useMemo(() => new Set(installed.map((version) => version.id)), [installed])
  const launchBusy = launch.status === 'preparing' || launch.status === 'starting' || launch.status === 'running'

  useEffect(() => {
    if (!settings) return
    if (!manifest) {
      void loadManifest()
    } else if (manifest.source !== settings.source) {
      void loadManifest(true)
    }
  }, [settings, manifest, loadManifest])

  useEffect(() => {
    setVisibleCount(60)
  }, [category, query])

  const counts = useMemo(() => {
    const versions = manifest?.versions ?? []
    return {
      release: versions.filter((version) => categoryOf(version) === 'release').length,
      snapshot: versions.filter((version) => categoryOf(version) === 'snapshot').length,
      old: versions.filter((version) => categoryOf(version) === 'old').length,
      all: versions.length
    }
  }, [manifest])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const versions = manifest?.versions ?? []
    return versions.filter((version) => {
      if (category !== 'all' && categoryOf(version) !== category) return false
      if (keyword && !version.id.toLowerCase().includes(keyword)) return false
      return true
    })
  }, [manifest, category, query])

  const latest = manifest?.latest.release ?? null
  const latestEntry = manifest?.versions.find((version) => version.id === latest) ?? null
  const latestInstalled = latest ? installedIds.has(latest) : false
  const latestTask = latest
    ? tasks.find((task) => task.kind === 'install' && task.versionId === latest && task.status === 'running')
    : undefined

  const visible = filtered.slice(0, visibleCount)
  const remaining = filtered.length - visible.length

  const taskFor = (versionId: string) =>
    tasks.find((task) => task.kind === 'install' && task.versionId === versionId && task.status === 'running')

  const handleSourceChange = async (next: DownloadSource) => {
    if (next === source) return
    const updated = await patchSettings({ source: next })
    if (updated) {
      await loadManifest(true)
      toast(
        'info',
        next === 'mirror' ? '已切换到 BMCLAPI 镜像源' : '已切换到官方下载源',
        next === 'mirror' ? '适合中国大陆网络环境' : '直连 Mojang 官方下载服务器'
      )
    }
  }

  const handlePlay = (versionId: string) => {
    if (launchBusy) {
      toast('info', '已有游戏正在启动或运行', '请先等待当前进程结束')
      return
    }
    if (!installedIds.has(versionId)) return
    if (!accounts.activeId) {
      setAccountModalOpen(true)
      return
    }
    if (versionId !== selectedVersionId) selectVersion(versionId)
    void startLaunch(versionId)
  }

  const handleLatest = () => {
    if (!latest) return
    if (latestInstalled) handlePlay(latest)
    else void installVersion(latest)
  }

  const refresh = async () => {
    await loadManifest(true)
    const error = useLauncher.getState().manifestError
    if (error) toast('error', '刷新版本列表失败', error)
    else toast('success', '版本列表已更新')
  }

  return (
    <div className="page page--downloads">
      <header className="page-head downloads-head">
        <div className="page-head-copy">
          <span className="page-eyebrow">
            <Download size={14} />
            下载中心
          </span>
          <h1>获取 Minecraft</h1>
          <p>浏览 Mojang 官方版本元数据，安装游戏本体会自动补齐运行库、资源文件与 Java。</p>
        </div>
        <div className="downloads-head-actions">
          <div className="source-control">
            <span className="source-control-label">
              <Globe size={13} />
              下载源
            </span>
            <Segmented
              size="sm"
              value={source}
              options={[
                { value: 'mirror', label: 'BMCLAPI 镜像', hint: '中国大陆加速线路' },
                { value: 'official', label: '官方源', hint: 'Mojang 官方服务器' }
              ]}
              onChange={(value) => void handleSourceChange(value)}
            />
          </div>
          <IconButton label="刷新版本列表" tone="soft" onClick={() => void refresh()}>
            <RefreshCw size={15} className={manifestLoading ? 'spin' : ''} />
          </IconButton>
        </div>
      </header>

      <div className="downloads-toolbar card">
        <div className="download-category-tabs" role="tablist">
          {CATEGORIES.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={category === item.value}
              className={`download-category ${category === item.value ? 'is-active' : ''}`}
              onClick={() => setCategory(item.value)}
            >
              {item.label}
              <span>{counts[item.value]}</span>
            </button>
          ))}
        </div>
        <div className="text-input downloads-search">
          <Search size={15} />
          <input
            value={query}
            placeholder="搜索版本号，例如 1.21.1"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="input-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="downloads-scroll">
        {manifestError && !manifest && (
          <div className="downloads-error card">
            <span className="downloads-error-icon">
              <AlertTriangle size={22} />
            </span>
            <div>
              <h3>无法获取版本列表</h3>
              <p>{manifestError}</p>
            </div>
            <div className="downloads-error-actions">
              <button type="button" className="button button--primary" onClick={() => void refresh()}>
                <RefreshCw size={14} />
                重试
              </button>
              {source === 'mirror' && (
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => void handleSourceChange('official')}
                >
                  改用官方源
                </button>
              )}
            </div>
          </div>
        )}

        {!manifest && manifestLoading && (
          <>
            <div className="featured card featured--skeleton">
              <div className="skeleton skeleton--title" />
              <div className="skeleton skeleton--line" />
              <div className="skeleton skeleton--button" />
            </div>
            <div className="version-list card">
              {Array.from({ length: 7 }, (_, index) => (
                <div className="version-list-row is-skeleton" key={index}>
                  <div className="skeleton skeleton--icon" />
                  <div className="skeleton skeleton--line" />
                </div>
              ))}
            </div>
          </>
        )}

        {manifest && (
          <>
            {latest && (
              <section className="featured card">
                <div className="featured-glow" />
                <div className="featured-copy">
                  <span className="featured-eyebrow">
                    <Sparkles size={14} />
                    最新正式版
                  </span>
                  <div className="featured-title">
                    <BlockIcon type="release" size={54} />
                    <div>
                      <h2>{latest}</h2>
                      <div className="featured-tags">
                        <span className="type-tag type-tag--release">正式版</span>
                        <Badge tone="neutral">RELEASE</Badge>
                      </div>
                    </div>
                  </div>
                  <p className="featured-description">
                    当前最新的稳定版本。安装时会自动匹配运行库与 Java 运行时，适合日常游玩与长期存档。
                  </p>
                  <div className="featured-meta">
                    <span>
                      <Clock3 size={13} />
                      发布于 {latestEntry ? formatDate(latestEntry.releaseTime) : '未知'}
                    </span>
                    <span>
                      <HardDriveDownload size={13} />
                      {source === 'mirror' ? 'BMCLAPI 镜像加速' : 'Mojang 官方线路'}
                    </span>
                  </div>

                  {latestTask ? (
                    <div className="featured-progress">
                      <div className="featured-progress-head">
                        <span>
                          {latestTask.stage} · {Math.round(latestTask.progress)}%
                          {latestTask.detail.speed > 0 ? ` · ${formatSpeed(latestTask.detail.speed)}` : ''}
                        </span>
                        <button type="button" className="link-button" onClick={() => void cancelTask(latestTask.id)}>
                          取消下载
                        </button>
                      </div>
                      <ProgressBar percent={latestTask.progress} />
                    </div>
                  ) : (
                    <div className="featured-actions">
                      <button
                        type="button"
                        className="button button--primary"
                        onClick={handleLatest}
                        disabled={launchBusy && latestInstalled}
                      >
                        {latestInstalled ? <Play size={15} fill="currentColor" /> : <Download size={15} />}
                        {latestInstalled ? '启动游戏' : '安装此版本'}
                      </button>
                      {latestInstalled && (
                        <button
                          type="button"
                          className="button button--soft"
                          onClick={() => void installVersion(latest)}
                        >
                          <RefreshCw size={14} />
                          补全文件
                        </button>
                      )}
                      <span className="featured-status">
                        {latestInstalled ? (
                          <>
                            <Badge tone="success">已安装</Badge>
                            已准备就绪
                          </>
                        ) : (
                          '自动下载约 300–600 MB 游戏文件'
                        )}
                      </span>
                    </div>
                  )}
                </div>
                <div className="featured-art" aria-hidden="true">
                  <span className="featured-ring featured-ring--one" />
                  <span className="featured-ring featured-ring--two" />
                  <BlockIcon type="release" size={132} className="featured-block" />
                  <span className="featured-spark featured-spark--one" />
                  <span className="featured-spark featured-spark--two" />
                </div>
              </section>
            )}

            {manifestError && (
              <div className="inline-error">
                <AlertTriangle size={14} />
                <span>刷新版本列表失败：{manifestError}，当前显示的是缓存数据。</span>
                <button type="button" className="link-button" onClick={() => void refresh()}>
                  重试
                </button>
              </div>
            )}

            <section className="version-list card">
              <header className="version-list-head">
                <div>版本</div>
                <div>类型</div>
                <div>发布时间</div>
                <div>状态</div>
                <div className="align-right">操作</div>
              </header>

              {visible.length === 0 && (
                <EmptyState
                  icon={<Search size={24} />}
                  title="没有找到匹配的版本"
                  description={
                    query ? `「${query}」没有出现在当前分类中，试试切换分类或清空搜索。` : '当前分类暂无版本。'
                  }
                  action={
                    query ? (
                      <button type="button" className="button button--soft" onClick={() => setQuery('')}>
                        清空搜索
                      </button>
                    ) : undefined
                  }
                />
              )}

              {visible.map((version) => {
                const isInstalled = installedIds.has(version.id)
                const task = taskFor(version.id)
                const selected = version.id === selectedVersionId
                return (
                  <div key={version.id} className={`version-list-row ${selected ? 'is-selected' : ''}`}>
                    <div className="version-row-main">
                      <BlockIcon type={version.type} size={36} />
                      <div className="version-row-copy">
                        <div className="version-row-name">
                          <strong>Minecraft {version.id}</strong>
                          {selected && <Badge tone="accent">当前</Badge>}
                        </div>
                        {task ? (
                          <div className="version-row-progress">
                            <ProgressBar percent={task.progress} size="sm" />
                            <span>{Math.round(task.progress)}%</span>
                          </div>
                        ) : (
                          <span className="version-row-id">{version.id}</span>
                        )}
                      </div>
                    </div>
                    <div>
                      <span className={`type-tag type-tag--${versionTypeKind(version.type)}`}>
                        {versionTypeLabel(version.type)}
                      </span>
                    </div>
                    <div className="version-row-date">{formatDate(version.releaseTime)}</div>
                    <div>
                      {task ? (
                        <Badge tone="accent">
                          <Spinner size={10} />
                          安装中
                        </Badge>
                      ) : isInstalled ? (
                        <Badge tone="success">已安装</Badge>
                      ) : (
                        <Badge tone="neutral">未安装</Badge>
                      )}
                    </div>
                    <div className="version-row-actions">
                      {task ? (
                        <>
                          <span className="version-task-speed">
                            {task.detail.current}/{task.detail.total || '—'}
                            {task.detail.speed > 0 ? ` · ${formatSpeed(task.detail.speed)}` : ''}
                          </span>
                          <IconButton label="取消下载" tone="danger" onClick={() => void cancelTask(task.id)}>
                            <X size={15} />
                          </IconButton>
                        </>
                      ) : isInstalled ? (
                        <>
                          <button
                            type="button"
                            className="button button--primary button--xs"
                            onClick={() => handlePlay(version.id)}
                            disabled={launchBusy}
                          >
                            <Play size={12} fill="currentColor" />
                            启动
                          </button>
                          <IconButton
                            label="补全游戏文件"
                            tone="soft"
                            onClick={() => void installVersion(version.id)}
                          >
                            <RefreshCw size={14} />
                          </IconButton>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="button button--soft button--xs install-action"
                          onClick={() => void installVersion(version.id)}
                        >
                          <Download size={13} />
                          安装
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}

              {remaining > 0 && (
                <button
                  type="button"
                  className="load-more"
                  onClick={() => setVisibleCount((count) => count + 80)}
                >
                  加载更多
                  <span>还有 {remaining} 个版本</span>
                  <ChevronRight size={14} className="load-more-icon" />
                </button>
              )}
            </section>

            <p className="downloads-footnote">
              <Globe size={12} />
              版本列表与下载地址来自 Mojang 官方元数据。
              {source === 'mirror' ? '当前使用 BMCLAPI 镜像加速，资源完整性会在下载后校验。' : '当前直连官方下载服务器。'}
            </p>
          </>
        )}

        {manifest && manifestLoading && (
          <div className="refreshing-indicator">
            <Spinner size={13} />
            正在刷新版本列表…
          </div>
        )}
      </div>
    </div>
  )
}
