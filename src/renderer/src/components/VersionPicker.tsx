import { useMemo, useState } from 'react'
import {
  Boxes,
  Check,
  Download,
  FolderOpen,
  Layers,
  PackagePlus,
  Search,
  Trash2
} from 'lucide-react'
import type { InstanceSummary, InstalledVersion } from '@shared/types'
import { useLauncher } from '../store'
import {
  cleanError,
  javaRequirement,
  loaderKind,
  loaderLabel,
  relativeTime,
  versionTypeLabel
} from '../lib/format'
import { Badge, ConfirmDialog, EmptyState, IconButton, Modal } from './ui'
import { BlockIcon } from './visuals'

export function VersionPicker() {
  const open = useLauncher((state) => state.versionPickerOpen)
  const setOpen = useLauncher((state) => state.setVersionPickerOpen)
  const installed = useLauncher((state) => state.installed)
  const instances = useLauncher((state) => state.instances)
  const loading = useLauncher((state) => state.installedLoading || state.instancesLoading)
  const selectedId = useLauncher((state) => state.selectedVersionId)
  const selectedInstanceId = useLauncher((state) => state.selectedInstanceId)
  const launch = useLauncher((state) => state.launch)
  const selectVersion = useLauncher((state) => state.selectVersion)
  const selectInstance = useLauncher((state) => state.selectInstance)
  const setPage = useLauncher((state) => state.setPage)
  const removeVersion = useLauncher((state) => state.removeVersion)
  const importModpack = useLauncher((state) => state.importModpack)
  const toast = useLauncher((state) => state.toast)

  const [query, setQuery] = useState('')
  const [pendingDelete, setPendingDelete] = useState<InstalledVersion | null>(null)
  const [deleting, setDeleting] = useState(false)

  const keyword = query.trim().toLowerCase()
  const visibleInstalled = useMemo(() => {
    const managed = new Set(
      instances
        .filter((instance) => instance.loader !== 'vanilla')
        .map((instance) => instance.versionId)
    )
    return installed.filter((version) => !managed.has(version.id))
  }, [installed, instances])
  const filteredVersions = useMemo(() => {
    if (!keyword) return visibleInstalled
    return visibleInstalled.filter(
      (version) =>
        version.id.toLowerCase().includes(keyword) ||
        (version.loader ?? '').toLowerCase().includes(keyword)
    )
  }, [visibleInstalled, keyword])
  const filteredInstances = useMemo(() => {
    if (!keyword) return instances
    return instances.filter(
      (instance) =>
        instance.name.toLowerCase().includes(keyword) ||
        instance.gameVersion.toLowerCase().includes(keyword) ||
        instance.loader.toLowerCase().includes(keyword)
    )
  }, [instances, keyword])

  const handlePick = (version: InstalledVersion) => {
    selectVersion(version.id)
    setOpen(false)
  }

  const handlePickInstance = (instance: InstanceSummary) => {
    selectInstance(instance.id)
    setOpen(false)
  }

  const handleRemove = async () => {
    if (!pendingDelete) return
    setDeleting(true)
    await removeVersion(pendingDelete.id)
    setDeleting(false)
    setPendingDelete(null)
  }

  const openFolder = (version: InstalledVersion) => {
    void window.ccl.versions.openFolder(version.id).catch((error) => {
      toast('error', '无法打开版本文件夹', cleanError(error))
    })
  }

  const openInstanceFolder = (instance: InstanceSummary) => {
    void window.ccl.instances.openFolder(instance.id).catch((error) => {
      toast('error', '无法打开实例文件夹', cleanError(error))
    })
  }

  const launchActive = launch.status === 'running' || launch.status === 'starting'
  const runningInstanceId = launchActive ? launch.instanceId : null
  const runningVersion = launchActive ? launch.versionId : null
  const totalCount = visibleInstalled.length + instances.length
  const noMatch = totalCount > 0 && filteredInstances.length === 0 && filteredVersions.length === 0

  return (
    <>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="选择版本或实例"
        subtitle={`${visibleInstalled.length} 个版本 · ${instances.length} 个实例，单击即可设为当前目标`}
        icon={<Layers size={20} />}
        size="md"
        footer={
          <div className="version-picker-footer">
            <div className="version-picker-footer-group">
              <button
                type="button"
                className="button button--ghost"
                onClick={() => {
                  setOpen(false)
                  void importModpack()
                }}
              >
                <PackagePlus size={15} />
                导入整合包
              </button>
              <button
                type="button"
                className="button button--ghost"
                onClick={() => {
                  setOpen(false)
                  setPage('downloads')
                }}
              >
                <Download size={15} />
                下载新版本
              </button>
            </div>
            <button type="button" className="button button--soft" onClick={() => setOpen(false)}>
              关闭
            </button>
          </div>
        }
      >
        <div className="text-input picker-search">
          <Search size={15} />
          <input
            value={query}
            placeholder="搜索版本、实例、加载器"
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
          />
        </div>

        {loading && <div className="picker-loading">正在扫描版本与实例…</div>}

        {!loading && totalCount === 0 && (
          <EmptyState
            icon={<Boxes size={24} />}
            title="还没有版本或实例"
            description="下载一个原版版本，或导入一个 .mrpack 整合包开始。"
            action={
              <div className="picker-empty-actions">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => {
                    setOpen(false)
                    setPage('downloads')
                  }}
                >
                  <Download size={15} />
                  前往下载中心
                </button>
                <button
                  type="button"
                  className="button button--soft"
                  onClick={() => {
                    setOpen(false)
                    setPage('instances')
                  }}
                >
                  <Boxes size={15} />
                  管理实例
                </button>
              </div>
            }
          />
        )}

        {!loading && noMatch && <div className="picker-loading">没有匹配「{query}」的内容</div>}

        <div className="picker-scroll">
          {filteredInstances.length > 0 && (
            <section className="picker-section">
              <div className="picker-section-head">
                <span>我的实例</span>
                <Badge tone="accent">{filteredInstances.length}</Badge>
              </div>
              <div className="version-pick-list">
                {filteredInstances.map((instance) => {
                  const selected = instance.id === selectedInstanceId
                  const isRunning = instance.id === runningInstanceId
                  return (
                    <button
                      key={instance.id}
                      type="button"
                      className={`version-pick-row ${selected ? 'is-selected' : ''}`}
                      onClick={() => handlePickInstance(instance)}
                    >
                      <span className="instance-pick-icon">
                        {instance.iconUrl ? (
                          <img src={instance.iconUrl} alt="" loading="lazy" />
                        ) : (
                          <Boxes size={20} />
                        )}
                      </span>
                      <span className="version-pick-copy">
                        <span className="version-pick-name">
                          {instance.name}
                          {instance.loader !== 'vanilla' && (
                            <span className={`loader-tag loader-tag--${loaderKind(instance.loader)}`}>
                              {loaderLabel(instance.loader)}
                            </span>
                          )}
                          {isRunning && <Badge tone="success">运行中</Badge>}
                        </span>
                        <span className="version-pick-meta">
                          Minecraft {instance.gameVersion} · {instance.modCount} 个模组 ·{' '}
                          {relativeTime(instance.lastPlayed)}
                        </span>
                      </span>
                      <span className="version-pick-actions">
                        <IconButton
                          label="打开实例目录"
                          onClick={(event) => {
                            event.stopPropagation()
                            openInstanceFolder(instance)
                          }}
                        >
                          <FolderOpen size={15} />
                        </IconButton>
                      </span>
                      <span className={`version-pick-check ${selected ? 'is-on' : ''}`}>
                        {selected && <Check size={13} strokeWidth={3} />}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          {filteredVersions.length > 0 && (
            <section className="picker-section">
              <div className="picker-section-head">
                <span>原版版本</span>
                <Badge tone="neutral">{filteredVersions.length}</Badge>
              </div>
              <div className="version-pick-list">
                {filteredVersions.map((version) => {
                  const selected = !selectedInstanceId && version.id === selectedId
                  const isRunning = !runningInstanceId && version.id === runningVersion
                  return (
                    <button
                      key={version.id}
                      type="button"
                      className={`version-pick-row ${selected ? 'is-selected' : ''}`}
                      onClick={() => handlePick(version)}
                    >
                      <BlockIcon version={version} size={42} />
                      <span className="version-pick-copy">
                        <span className="version-pick-name">
                          {version.id}
                          {version.loader && (
                            <span className={`loader-tag loader-tag--${loaderKind(version.loader)}`}>
                              {loaderLabel(version.loader)}
                            </span>
                          )}
                          {isRunning && <Badge tone="success">运行中</Badge>}
                        </span>
                        <span className="version-pick-meta">
                          {versionTypeLabel(version.type)} · {javaRequirement(version.javaMajor)} ·{' '}
                          {relativeTime(version.lastPlayed)}
                        </span>
                      </span>
                      <span className="version-pick-actions">
                        <IconButton
                          label="打开版本文件夹"
                          onClick={(event) => {
                            event.stopPropagation()
                            openFolder(version)
                          }}
                        >
                          <FolderOpen size={15} />
                        </IconButton>
                        <IconButton
                          label="删除版本"
                          tone="danger"
                          disabled={isRunning}
                          onClick={(event) => {
                            event.stopPropagation()
                            setPendingDelete(version)
                          }}
                        >
                          <Trash2 size={15} />
                        </IconButton>
                      </span>
                      <span className={`version-pick-check ${selected ? 'is-on' : ''}`}>
                        {selected && <Check size={13} strokeWidth={3} />}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除版本"
        message={
          <>
            将删除版本 <strong>{pendingDelete?.id}</strong> 及其同目录下的游戏文件。
            <br />
            共享的资源与运行库不会受到影响。
          </>
        }
        confirmLabel="删除"
        danger
        busy={deleting}
        onConfirm={() => void handleRemove()}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  )
}
