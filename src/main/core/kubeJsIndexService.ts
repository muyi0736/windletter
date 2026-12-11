import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { KubeJsIndexProgress, KubeJsIndexStatus } from '../../shared/types'
import { getConfigDir } from './config'
import { buildKubeJsIndex } from './kubeJsIndex'

interface WorkerMessage {
  id: number
  type: 'progress' | 'result' | 'error'
  progress?: KubeJsIndexProgress
  status?: KubeJsIndexStatus
  error?: string
}

let current: {
  child: UtilityProcess
  id: number
  onProgress: (progress: KubeJsIndexProgress) => void
  resolve: (status: KubeJsIndexStatus) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
} | null = null
let nextId = 1

export function buildKubeJsIndexIsolated(
  instanceId: string,
  onProgress: (progress: KubeJsIndexProgress) => void
): Promise<KubeJsIndexStatus> {
  if (current) return Promise.reject(new Error('已有索引任务正在进行'))
  const workerPath = join(__dirname, 'kubeJsIndexWorker.js')
  if (!existsSync(workerPath)) return buildKubeJsIndex(instanceId, onProgress)

  const id = nextId++
  return new Promise<KubeJsIndexStatus>((resolve, reject) => {
    const child = utilityProcess.fork(workerPath, [], {
      serviceName: 'windletter-kubejs-index',
      stdio: 'ignore',
      env: {
        ...process.env,
        WINDLETTER_CONFIG_DIR: getConfigDir(),
        WINDLETTER_NO_CONFIG_WRITE: '1'
      }
    })
    const timer = setTimeout(() => {
      finish(undefined, 'KubeJS 索引超时')
    }, 10 * 60_000)
    const finish = (status?: KubeJsIndexStatus, error?: string): void => {
      if (!current || current.id !== id) return
      clearTimeout(timer)
      current = null
      child.kill()
      if (status) resolve(status)
      else reject(new Error(error || 'KubeJS 索引失败'))
    }
    current = { child, id, onProgress, resolve, reject, timer }
    child.on('message', (message) => {
      const reply = message as WorkerMessage
      if (!reply || reply.id !== id) return
      if (reply.type === 'progress' && reply.progress) onProgress(reply.progress)
      else if (reply.type === 'result') finish(reply.status)
      else finish(undefined, reply.error)
    })
    child.on('exit', (code) => {
      if (current?.id !== id) return
      finish(undefined, `KubeJS 索引进程退出（${code ?? 'unknown'}）`)
    })
    child.on('error', (error) => {
      finish(undefined, String(error || 'KubeJS 索引进程错误'))
    })
    child.postMessage({ id, instanceId })
  })
}

export function cancelKubeJsIndexIsolated(): boolean {
  const job = current
  if (!job) return false
  current = null
  clearTimeout(job.timer)
  job.child.kill()
  job.reject(new Error('索引已取消'))
  return true
}
