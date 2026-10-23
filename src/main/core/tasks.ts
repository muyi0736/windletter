import { randomUUID } from 'node:crypto'
import type { DownloadDetail, TaskState, TaskStatus } from '../../shared/types'
import { CancellationError } from './net'
import { emptyDetail, type TaskProgress } from './progress'

export interface StartTaskOptions {
  kind: 'install' | 'java' | 'modpack'
  title: string
  versionId?: string
  projectId?: string
  run: (context: {
    id: string
    signal: AbortSignal
    progress: TaskProgress
  }) => Promise<{ instanceId?: string } | void>
}

class TaskManager {
  private tasks = new Map<string, TaskState>()
  private controllers = new Map<string, AbortController>()
  private listener: ((task: TaskState) => void) | null = null

  setListener(listener: (task: TaskState) => void): void {
    this.listener = listener
  }

  list(): TaskState[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt - a.createdAt)
  }

  findRunning(kind: TaskState['kind'], versionId?: string): TaskState | null {
    for (const task of this.tasks.values()) {
      if (task.status === 'running' && task.kind === kind && (!versionId || task.versionId === versionId)) {
        return { ...task }
      }
    }
    return null
  }

  start(options: StartTaskOptions): TaskState {
    const id = randomUUID()
    const controller = new AbortController()
    const task: TaskState = {
      id,
      kind: options.kind,
      title: options.title,
      stage: '准备中',
      progress: 0,
      detail: emptyDetail(),
      status: 'running',
      versionId: options.versionId,
      projectId: options.projectId,
      createdAt: Date.now()
    }
    this.tasks.set(id, task)
    this.controllers.set(id, controller)
    this.emit(task)
    void this.execute(id, controller, options)
    return { ...task }
  }

  private async execute(
    id: string,
    controller: AbortController,
    options: StartTaskOptions
  ): Promise<void> {
    const progress: TaskProgress = (info) => {
      const task = this.tasks.get(id)
      if (!task || task.status !== 'running') return
      task.stage = info.stage
      task.progress = info.percent
      task.detail = { ...info.detail } satisfies DownloadDetail
      task.message = info.message
      this.emit(task)
    }
    try {
      const result = await options.run({ id, signal: controller.signal, progress })
      const task = this.tasks.get(id)
      if (!task) return
      if (result && typeof result === 'object' && typeof result.instanceId === 'string') {
        task.instanceId = result.instanceId
      }
      task.status = 'done'
      task.stage = '完成'
      task.progress = 100
      task.detail.speed = 0
      this.emit(task)
    } catch (err) {
      const task = this.tasks.get(id)
      if (!task) return
      if (controller.signal.aborted || err instanceof CancellationError) {
        task.status = 'cancelled'
        task.stage = '已取消'
        task.message = '任务已取消'
      } else {
        task.status = 'error'
        task.stage = '失败'
        task.error = err instanceof Error ? err.message : String(err)
        task.message = task.error
      }
      task.detail.speed = 0
      this.emit(task)
    } finally {
      this.controllers.delete(id)
    }
  }

  cancel(id: string): void {
    const task = this.tasks.get(id)
    if (!task || task.status !== 'running') return
    this.controllers.get(id)?.abort()
    task.stage = '正在取消…'
    this.emit(task)
  }

  private updateStatus(id: string, status: TaskStatus): void {
    const task = this.tasks.get(id)
    if (!task) return
    task.status = status
    this.emit(task)
  }

  private emit(task: TaskState): void {
    this.listener?.({ ...task, detail: { ...task.detail } })
  }
}

export const taskManager = new TaskManager()
