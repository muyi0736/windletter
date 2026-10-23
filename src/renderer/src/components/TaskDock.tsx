import { useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Coffee,
  Download,
  ListChecks,
  Package,
  X
} from 'lucide-react'
import { useLauncher } from '../store'
import { formatBytes, formatSpeed } from '../lib/format'
import { ProgressBar, Spinner } from './ui'

export function TaskDock() {
  const tasks = useLauncher((state) => state.tasks)
  const cancelTask = useLauncher((state) => state.cancelTask)
  const consoleOpen = useLauncher((state) => state.consoleOpen)
  const [collapsed, setCollapsed] = useState(false)

  if (tasks.length === 0 || consoleOpen) return null

  const ordered = [...tasks].sort((a, b) => {
    if (a.status === 'running' && b.status !== 'running') return -1
    if (a.status !== 'running' && b.status === 'running') return 1
    return b.createdAt - a.createdAt
  })
  const running = ordered.filter((task) => task.status === 'running').length

  return (
    <aside className={`task-dock ${collapsed ? 'is-collapsed' : ''}`} aria-label="任务队列">
      <button type="button" className="task-dock-head" onClick={() => setCollapsed((value) => !value)}>
        <span className="task-dock-title">
          <ListChecks size={15} />
          任务队列
          {running > 0 && <span className="task-dock-count">{running}</span>}
        </span>
        <span className="task-dock-hint">
          {running > 0 ? '正在处理任务' : '全部完成'}
          <ChevronDown size={14} className="task-dock-chevron" />
        </span>
      </button>

      {!collapsed && (
        <div className="task-dock-list">
          {ordered.map((task) => {
            const runningTask = task.status === 'running'
            const total = task.detail.total > 0 ? task.detail.total : 0
            const current = task.detail.current
            return (
              <article key={task.id} className={`task-card task-card--${task.status}`}>
                <div className="task-card-icon">
                  {task.kind === 'install' ? (
                    <Download size={16} />
                  ) : task.kind === 'modpack' ? (
                    <Package size={16} />
                  ) : (
                    <Coffee size={16} />
                  )}
                </div>
                <div className="task-card-body">
                  <div className="task-card-top">
                    <strong title={task.title}>{task.title}</strong>
                    {runningTask ? (
                      <button
                        type="button"
                        className="task-cancel"
                        onClick={() => void cancelTask(task.id)}
                        title="取消任务"
                        aria-label="取消任务"
                      >
                        <X size={13} />
                      </button>
                    ) : task.status === 'done' ? (
                      <span className="task-state task-state--done">
                        <Check size={13} />
                        完成
                      </span>
                    ) : task.status === 'error' ? (
                      <span className="task-state task-state--error">
                        <AlertTriangle size={12} />
                        失败
                      </span>
                    ) : (
                      <span className="task-state task-state--muted">已取消</span>
                    )}
                  </div>
                  <div className="task-card-stage">
                    <span>{task.stage}</span>
                    {runningTask && total > 0 && (
                      <span>
                        {current}/{total} · {formatSpeed(task.detail.speed)}
                      </span>
                    )}
                    {runningTask && total === 0 && task.detail.bytesTotal > 0 && (
                      <span>
                        {formatBytes(task.detail.bytesDone)} / {formatBytes(task.detail.bytesTotal)}
                      </span>
                    )}
                    {runningTask && <Spinner size={12} />}
                  </div>
                  <ProgressBar
                    percent={task.progress}
                    tone={task.status === 'error' ? 'danger' : task.status === 'done' ? 'success' : 'accent'}
                    size="sm"
                  />
                  {task.error && <p className="task-error-text">{task.error}</p>}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </aside>
  )
}
