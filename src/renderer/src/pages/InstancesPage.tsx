import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Boxes,
  Clock3,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  PackagePlus,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type { InstanceSummary, ModrinthProjectView } from '@shared/types'
import { useLauncher } from '../store'
import {
  cleanError,
  formatCount,
  formatDate,
  loaderKind,
  loaderLabel,
  relativeTime
} from '../lib/format'
import {
  Badge,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Segmented,
  Spinner
} from '../components/ui'

type Tab = 'mine' | 'discover'

const KNOWN_LOADERS = ['fabric', 'quilt', 'forge', 'neoforge']

function latestGameVersion(versions: string[]): string | null {
  return versions.length ? versions[versions.length - 1] : null
}

export function InstancesPage() {
  const instances = useLauncher((state) => state.instances)
  const instancesLoading = useLauncher((state) => state.instancesLoading)
  const tasks = useLauncher((state) => state.tasks)
  const launch = useLauncher((state) => state.launch)
  const accounts = useLauncher((state) => state.accounts)
  const selectedInstanceId = useLauncher((state) => state.selectedInstanceId)
  const refreshInstances = useLauncher((state) => state.refreshInstances)
  const selectInstance = useLauncher((state) => state.selectInstance)
  const startInstance = useLauncher((state) => state.startInstance)
  const importModpack = useLauncher((state) => state.importModpack)
  const installModrinth = useLauncher((state) => state.installModrinth)
  const removeInstance = useLauncher((state) => state.removeInstance)
  const setAccountModalOpen = useLauncher((state) => state.setAccountModalOpen)
  const toast = useLauncher((state) => state.toast)

  const [tab, setTab] = useState<Tab>('mine')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ModrinthProjectView[]>([])
  const [totalHits, setTotalHits] = useState(0)
  const [offset, setOffset] = useState(0)
  const [searching, setSearching] = useState(false)
  const [searchingMore, setSearchingMore] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<InstanceSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const searchSeq = useRef(0)
  const discoverStarted = useRef(false)

  const launchBusy = launch.status === 'preparing' || launch.status === 'starting'
  const running = launch.status === 'running'
  const launchActive = launchBusy || running

  useEffect(() => {
    void refreshInstances()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const runSearch = useCallback(
    async (keyword: string, nextOffset: number, append: boolean) => {
      const seq = ++searchSeq.current
      if (append) setSearchingMore(true)
      else setSearching(true)
      setSearchError(null)
      try {
        const result = await window.ccl.modrinth.search(keyword, nextOffset)
        if (seq !== searchSeq.current) return
        setHits((previous) => (append ? [...previous, ...result.hits] : result.hits))
        setTotalHits(result.totalHits)
        setOffset(result.offset + result.hits.length)
      } catch (error) {
        if (seq === searchSeq.current) setSearchError(cleanError(error))
      } finally {
        if (seq === searchSeq.current) {
          setSearching(false)
          setSearchingMore(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    if (tab !== 'discover') return
    if (!discoverStarted.current) {
      discoverStarted.current = true
      void runSearch('', 0, false)
      return
    }
    const timer = setTimeout(() => {
      void runSearch(query, 0, false)
    }, 420)
    return () => clearTimeout(timer)
  }, [tab, query, runSearch])

  const taskForProject = (projectId: string) =>
    tasks.find(
      (task) =>
        task.kind === 'modpack' &&
        task.status === 'running' &&
        task.projectId === projectId
    )

  const handleLaunch = (instance: InstanceSummary) => {
    if (!accounts.activeId) {
      setAccountModalOpen(true)
      toast('info', '先添加一个账户', '离线账户也可以启动本地整合包')
      return
    }
    if (launchActive) {
      toast(
        'info',
        '已有游戏正在运行',
        launch.instanceId === instance.id ? '请回到启动页结束当前进程' : '请先结束当前游戏'
      )
      return
    }
    void startInstance(instance.id)
  }

  const handleDelete = async () => {
    if (!pendingDelete) return
    setDeleting(true)
    await removeInstance(pendingDelete.id)
    setDeleting(false)
    setPendingDelete(null)
  }

  const openFolder = (instance: InstanceSummary) => {
    void window.ccl.instances.openFolder(instance.id).catch((error) => {
      toast('error', '无法打开实例目录', cleanError(error))
    })
  }

  const openProject = (project: ModrinthProjectView) => {
    void window.ccl.app
      .openExternal(`https://modrinth.com/modpack/${encodeURIComponent(project.slug)}`)
      .catch((error) => toast('error', '无法打开网页', cleanError(error)))
  }

  return (
    <div className="page page--instances">
      <header className="page-head instances-head">
        <div className="page-head-copy">
          <span className="page-eyebrow">
            <Boxes size={14} />
            实例与整合包
          </span>
          <h1>一整包世界，直接出发</h1>
          <p>导入本地 .mrpack，或从 Modrinth 发现整合包。实例拥有独立的模组与配置，共享游戏资源。</p>
        </div>
        <div className="instances-head-actions">
          <button
            type="button"
            className="button button--soft"
            disabled={instancesLoading}
            onClick={() => void refreshInstances()}
          >
            <RefreshCw size={15} className={instancesLoading ? 'spin' : ''} />
            刷新
          </button>
          <button type="button" className="button button--primary" onClick={() => void importModpack()}>
            <PackagePlus size={15} />
            导入 .mrpack
          </button>
        </div>
      </header>

      <div className="instances-tabs">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: 'mine', label: `我的实例 ${instances.length ? `· ${instances.length}` : ''}` },
            { value: 'discover', label: '发现整合包' }
          ]}
        />
        <span className="instances-tabs-hint">
          {tab === 'mine'
            ? '每个实例的模组、配置与存档彼此隔离'
            : '来自 Modrinth，安装最新稳定版本'}
        </span>
      </div>

      {tab === 'mine' ? (
        <div className="instances-body">
          {instancesLoading && instances.length === 0 ? (
            <div className="instances-loading card">
              <Spinner size={18} />
              正在读取实例列表…
            </div>
          ) : instances.length === 0 ? (
            <div className="card instances-empty">
              <EmptyState
                icon={<Boxes size={26} />}
                title="还没有整合包实例"
                description="导入一个 .mrpack，或去 Modrinth 挑一个现成的整合包。风信会补齐原版、加载器与模组文件。"
                action={
                  <div className="picker-empty-actions">
                    <button
                      type="button"
                      className="button button--primary"
                      onClick={() => void importModpack()}
                    >
                      <PackagePlus size={15} />
                      导入整合包
                    </button>
                    <button type="button" className="button button--soft" onClick={() => setTab('discover')}>
                      <Search size={15} />
                      发现整合包
                    </button>
                  </div>
                }
              />
            </div>
          ) : (
            <div className="instance-grid">
              {instances.map((instance) => {
                const isSelected = instance.id === selectedInstanceId
                const isRunning = launchActive && launch.instanceId === instance.id
                const canLaunch = !launchActive
                return (
                  <article
                    key={instance.id}
                    className={`instance-card card ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => selectInstance(instance.id)}
                  >
                    <div className="instance-card-head">
                      <span className="instance-card-icon">
                        {instance.iconUrl ? (
                          <img src={instance.iconUrl} alt="" loading="lazy" />
                        ) : (
                          <Boxes size={26} />
                        )}
                      </span>
                      <div className="instance-card-title">
                        <strong title={instance.name}>{instance.name}</strong>
                        <span title={instance.summary}>
                          {instance.summary || `Minecraft ${instance.gameVersion} 整合包`}
                        </span>
                      </div>
                      {isSelected && <Badge tone="accent">当前</Badge>}
                      {isRunning && <Badge tone="success">运行中</Badge>}
                    </div>

                    <div className="instance-tags">
                      <span className="type-tag type-tag--release">Minecraft {instance.gameVersion}</span>
                      {instance.loader !== 'vanilla' && (
                        <span className={`loader-tag loader-tag--${loaderKind(instance.loader)}`}>
                          {loaderLabel(instance.loader)}
                        </span>
                      )}
                      <span className="instance-tag-muted">{instance.modCount} 个模组</span>
                    </div>

                    <div className="instance-meta">
                      <span>
                        <Clock3 size={12} />
                        {relativeTime(instance.lastPlayed)}
                      </span>
                      <span>
                        <HardDrive size={12} />
                        {formatDate(instance.installedAt)} 安装
                      </span>
                    </div>

                    <div className="instance-actions">
                      <button
                        type="button"
                        className={`button button--primary button--sm ${isRunning ? 'is-running' : ''}`}
                        disabled={launchActive || !canLaunch}
                        title={isRunning ? '请回到启动页结束游戏' : undefined}
                        onClick={(event) => {
                          event.stopPropagation()
                          if (isRunning) return
                          handleLaunch(instance)
                        }}
                      >
                        {isRunning ? (
                          <Square size={13} fill="currentColor" />
                        ) : launchBusy ? (
                          <Spinner size={13} />
                        ) : (
                          <Play size={13} fill="currentColor" />
                        )}
                        {isRunning ? '运行中' : '启动'}
                      </button>
                      <button
                        type="button"
                        className="button button--soft button--sm"
                        onClick={(event) => {
                          event.stopPropagation()
                          openFolder(instance)
                        }}
                      >
                        <FolderOpen size={14} />
                        目录
                      </button>
                      <span className="instance-actions-tail">
                        <IconButton
                          label="删除实例"
                          tone="danger"
                          disabled={isRunning}
                          onClick={(event) => {
                            event.stopPropagation()
                            setPendingDelete(instance)
                          }}
                        >
                          <Trash2 size={15} />
                        </IconButton>
                      </span>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="instances-body">
          <div className="discover-bar">
            <form
              className="text-input discover-search"
              onSubmit={(event) => {
                event.preventDefault()
                void runSearch(query, 0, false)
              }}
            >
              <Search size={16} />
              <input
                value={query}
                placeholder="搜索 Modrinth 整合包，例如 优化、空岛、冒险"
                onChange={(event) => setQuery(event.target.value)}
                spellCheck={false}
              />
              {query && (
                <button
                  type="button"
                  className="discover-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setQuery('')}
                >
                  <X size={14} />
                </button>
              )}
            </form>
            <span className="discover-count">
              {searching ? '正在搜索…' : searchError ? '搜索失败' : `共 ${formatCount(totalHits)} 个整合包`}
            </span>
          </div>

          {searchError && (
            <div className="discover-error card">
              <span>{searchError}</span>
              <button
                type="button"
                className="button button--soft button--sm"
                onClick={() => void runSearch(query, 0, false)}
              >
                <RefreshCw size={14} />
                重试
              </button>
            </div>
          )}

          {searching && hits.length === 0 ? (
            <div className="instances-loading card">
              <Spinner size={18} />
              正在从 Modrinth 获取整合包…
            </div>
          ) : !searchError && hits.length === 0 && !searching ? (
            <div className="card instances-empty">
              <EmptyState
                icon={<Search size={26} />}
                title={`没有找到「${query}」相关的整合包`}
                description="换一个关键词试试，或者清空搜索看看热门整合包。"
              />
            </div>
          ) : (
            <>
              <div className="discover-list">
                {hits.map((project) => {
                  const task = taskForProject(project.projectId)
                  const gameVersion = latestGameVersion(project.gameVersions)
                  const loaders = project.categories.filter((category) =>
                    KNOWN_LOADERS.includes(category.toLowerCase())
                  )
                  const supported =
                    loaders.length === 0 ||
                    loaders.some((loader) => ['fabric', 'quilt'].includes(loader.toLowerCase()))
                  return (
                    <article key={project.projectId} className="discover-card card">
                      <span className="discover-icon">
                        {project.iconUrl ? (
                          <img src={project.iconUrl} alt="" loading="lazy" />
                        ) : (
                          <Boxes size={26} />
                        )}
                      </span>
                      <div className="discover-body">
                        <div className="discover-head">
                          <strong>{project.title}</strong>
                          <span>by {project.author}</span>
                        </div>
                        <p>{project.description || '这个整合包还没有填写简介。'}</p>
                        <div className="discover-tags">
                          {loaders.map((loader) => (
                            <span
                              key={loader}
                              className={`loader-tag loader-tag--${loaderKind(loader)}`}
                            >
                              {loaderLabel(loader)}
                            </span>
                          ))}
                          {gameVersion && (
                            <span className="type-tag type-tag--release">支持至 {gameVersion}</span>
                          )}
                          <span className="instance-tag-muted">
                            {formatCount(project.downloads)} 次下载
                          </span>
                        </div>
                      </div>
                      <div className="discover-actions">
                        <button
                          type="button"
                          className="button button--primary button--sm"
                          disabled={Boolean(task) || !supported}
                          title={supported ? undefined : '目前仅支持 Fabric / Quilt 整合包'}
                          onClick={() => void installModrinth(project)}
                        >
                          {task ? (
                            <Spinner size={13} />
                          ) : !supported ? (
                            <X size={13} />
                          ) : (
                            <Download size={14} />
                          )}
                          {task ? '安装中' : supported ? '安装' : '暂不支持'}
                        </button>
                        <IconButton label="在 Modrinth 查看" onClick={() => openProject(project)}>
                          <ExternalLink size={15} />
                        </IconButton>
                      </div>
                    </article>
                  )
                })}
              </div>

              <div className="discover-footer">
                <span>
                  已显示 {hits.length} / {formatCount(totalHits)}
                </span>
                {hits.length < Math.min(totalHits, 5000) && (
                  <button
                    type="button"
                    className="button button--soft button--sm"
                    disabled={searchingMore}
                    onClick={() => void runSearch(query, offset, true)}
                  >
                    {searchingMore && <Spinner size={13} />}
                    加载更多
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除实例"
        message={
          <>
            将删除实例 <strong>{pendingDelete?.name}</strong> 及其模组、配置与存档。
            <br />
            共享的原版文件、运行库与 Java 运行时不会被删除；不再被其他实例使用的加载器配置也会清理。
          </>
        }
        confirmLabel="删除实例"
        danger
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  )
}
