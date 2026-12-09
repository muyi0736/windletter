import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { InstanceLoader } from '../../shared/types'
import { scanMods, type ModScan } from './modScan'

interface WorkerReply {
  id: number
  ok: boolean
  result?: ModScan
  error?: string
}

interface Pending {
  resolve: (value: ModScan) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const WORKER_IDLE_MS = 60_000
const WORKER_TIMEOUT_MS = 60_000
const pending = new Map<number, Pending>()
let nextRequestId = 1
let worker: UtilityProcess | null = null
let idleTimer: NodeJS.Timeout | null = null

function clearIdle(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleStop(): void {
  clearIdle()
  if (pending.size > 0) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    const child = worker
    worker = null
    child?.kill()
  }, WORKER_IDLE_MS)
}

function failPending(message: string): void {
  for (const [id, item] of pending) {
    clearTimeout(item.timer)
    item.reject(new Error(message))
    pending.delete(id)
  }
}

function ensureWorker(): UtilityProcess | null {
  if (worker) return worker
  const workerPath = join(__dirname, 'modScanWorker.js')
  if (!existsSync(workerPath)) return null
  const child = utilityProcess.fork(workerPath, [], {
    serviceName: 'windletter-mod-scan',
    stdio: 'ignore'
  })
  worker = child
  child.on('message', (message) => {
    const reply = message as WorkerReply
    if (!reply || typeof reply.id !== 'number') return
    const item = pending.get(reply.id)
    if (!item) return
    pending.delete(reply.id)
    clearTimeout(item.timer)
    if (reply.ok && reply.result) item.resolve(reply.result)
    else item.reject(new Error(reply.error || '模组扫描失败'))
    scheduleIdleStop()
  })
  child.on('exit', (code) => {
    if (worker === child) worker = null
    clearIdle()
    failPending(`模组扫描进程退出（${code ?? 'unknown'}）`)
  })
  child.on('error', (error) => {
    if (worker === child) worker = null
    clearIdle()
    const message =
      error && typeof error === 'object' && 'message' in error
        ? String((error as { message: unknown }).message)
        : String(error || '模组扫描进程错误')
    failPending(message)
  })
  return child
}

/**
 * 体检的 jar 扫描放到 utilityProcess，扫描结束后保留 60 秒以复用元数据缓存，
 * 空闲退出后峰值内存不留在主进程。开发环境没有 worker 文件时退回主进程。
 */
export async function scanModsIsolated(
  gameDir: string,
  loader: InstanceLoader
): Promise<ModScan> {
  const child = ensureWorker()
  if (!child) return scanMods(gameDir, loader)
  clearIdle()
  const id = nextRequestId++
  return new Promise<ModScan>((resolve, reject) => {
    const timer = setTimeout(() => {
      const item = pending.get(id)
      if (!item) return
      pending.delete(id)
      item.reject(new Error('模组扫描超时'))
      const current = worker
      worker = null
      current?.kill()
    }, WORKER_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    child.postMessage({ id, gameDir, loader })
  })
}