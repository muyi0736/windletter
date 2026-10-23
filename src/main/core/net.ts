import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { hashFile, linkFromCache, storeInCache } from './contentCache'

export const USER_AGENT = 'WindletterLauncher/0.4.1'
const JSON_TIMEOUT = 30_000
const FILE_TIMEOUT = 5 * 60_000
const STALL_TIMEOUT = 20_000
const HOST_CONCURRENCY = 16

export class CancellationError extends Error {
  constructor(message = '操作已取消') {
    super(message)
    this.name = 'CancellationError'
  }
}

export class NetworkError extends Error {
  constructor(message: string, readonly url?: string) {
    super(message)
    this.name = 'NetworkError'
  }
}

function combinedSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function friendlyError(err: unknown, url: string): Error {
  if (err instanceof CancellationError) return err
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return new NetworkError('网络请求超时，请检查网络状态后重试', url)
  }
  if (err instanceof NetworkError) return err
  const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause
  const code = cause?.code ?? ''
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new NetworkError('无法连接到下载服务器，请检查网络或切换下载源', url)
  }
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') {
    return new NetworkError('连接被服务器重置，请稍后重试或切换下载源', url)
  }
  return new NetworkError(`网络请求失败：${cause?.message ?? (err as Error)?.message ?? '未知错误'}`, url)
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

/* ---------- 分主机并发 ---------- */
interface HostState {
  active: number
  waiters: Array<() => void>
}

const hostStates = new Map<string, HostState>()

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

async function acquireHost(host: string): Promise<() => void> {
  let state = hostStates.get(host)
  if (!state) {
    state = { active: 0, waiters: [] }
    hostStates.set(host, state)
  }
  const release = (): void => {
    const current = hostStates.get(host)
    if (!current) return
    current.active = Math.max(0, current.active - 1)
    const next = current.waiters.shift()
    if (next) next()
  }
  if (state.active < HOST_CONCURRENCY) {
    state.active += 1
    return release
  }
  await new Promise<void>((resolve) => state!.waiters.push(resolve))
  state.active += 1
  return release
}

/* ---------- 停滞超时 ---------- */
function createStallGuard(): {
  signal: AbortSignal
  touch: () => void
  clear: () => void
} {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const touch = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), STALL_TIMEOUT)
  }
  touch()
  return {
    signal: controller.signal,
    touch,
    clear: () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}

/* ---------- 断点元数据 ---------- */
interface PartMeta {
  etag?: string
  lastModified?: string
  url?: string
}

async function readMeta(path: string): Promise<PartMeta | null> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as PartMeta
  } catch {
    return null
  }
}

async function writeMeta(path: string, meta: PartMeta): Promise<void> {
  try {
    await fs.writeFile(path, JSON.stringify(meta), 'utf8')
  } catch {
    /* 元数据失败不影响续传 */
  }
}

async function removePart(part: string, metaPath: string): Promise<void> {
  await fs.rm(part, { force: true }).catch(() => undefined)
  await fs.rm(metaPath, { force: true }).catch(() => undefined)
}

/* ---------- JSON ---------- */
export async function fetchText(
  urls: string[],
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<string> {
  let lastError: Error | null = null
  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (options.signal?.aborted) throw new CancellationError()
        const response = await fetch(url, {
          headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
          signal: combinedSignal(options.signal, options.timeoutMs ?? JSON_TIMEOUT)
        })
        if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`)
        return await response.text()
      } catch (err) {
        lastError = friendlyError(err, url)
        if (options.signal?.aborted) throw new CancellationError()
        if (attempt === 0) await sleep(400)
      }
    }
  }
  throw lastError ?? new NetworkError('网络请求失败')
}

export async function fetchJson<T>(
  urls: string[],
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<T> {
  const text = await fetchText(urls, options)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new NetworkError('服务器返回了损坏的数据，请稍后重试')
  }
}

export function sha1OfText(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

/* ---------- 文件下载 ---------- */
export interface DownloadOptions {
  sha1?: string | null
  size?: number | null
  signal?: AbortSignal
  onBytes?: (bytes: number) => void
}

/**
 * 下载文件。具备：
 * - SHA1 缓存命中后直接硬链接，不发起网络请求；
 * - `.part` 断点续传（Range + If-Range）；
 * - 20 秒无数据停滞时中断并切换候选线路；
 * - 按主机名限制并发。
 */
export async function downloadFile(
  urls: string[],
  destination: string,
  options: DownloadOptions = {}
): Promise<void> {
  const expectedSha1 = options.sha1?.toLowerCase() ?? null
  if (expectedSha1) {
    const hit = await linkFromCache(expectedSha1, destination, options.size ?? null)
    if (hit) return
  }

  await fs.mkdir(dirname(destination), { recursive: true })
  const part = `${destination}.part`
  const metaPath = `${part}.json`
  let lastError: Error | null = null

  for (const url of urls) {
    let attempt = 0
    while (attempt < 2) {
      if (options.signal?.aborted) throw new CancellationError()
      let releaseHost: (() => void) | null = null
      let stall: ReturnType<typeof createStallGuard> | null = null

      try {
        let offset = 0
        try {
          offset = (await fs.stat(part)).size
        } catch {
          offset = 0
        }
        let meta = await readMeta(metaPath)

        if (options.size != null && offset > options.size) {
          await removePart(part, metaPath)
          offset = 0
          meta = null
        }

        if (offset > 0 && options.size != null && offset === options.size) {
          const info = await hashFile(part, options.signal)
          const matches = Boolean(info) && (!expectedSha1 || info!.sha1 === expectedSha1)
          if (matches) {
            await fs.rm(destination, { force: true }).catch(() => undefined)
            await fs.rename(part, destination)
            await fs.rm(metaPath, { force: true }).catch(() => undefined)
            if (expectedSha1) await storeInCache(expectedSha1, destination, options.size)
            return
          }
          await removePart(part, metaPath)
          offset = 0
          meta = null
        }

        const headers: Record<string, string> = {
          'User-Agent': USER_AGENT,
          Accept: '*/*'
        }
        if (offset > 0) {
          headers.Range = `bytes=${offset}-`
          if (meta?.etag) headers['If-Range'] = meta.etag
          else if (meta?.lastModified) headers['If-Range'] = meta.lastModified
        }

        const host = hostOf(url)
        if (host) releaseHost = await acquireHost(host)
        if (options.signal?.aborted) throw new CancellationError()
        stall = createStallGuard()

        const signals: AbortSignal[] = [AbortSignal.timeout(FILE_TIMEOUT), stall.signal]
        if (options.signal) signals.push(options.signal)
        const response = await fetch(url, { headers, signal: AbortSignal.any(signals) })
        if (options.signal?.aborted) throw new CancellationError()
        if (response.status === 416) {
          await removePart(part, metaPath)
          throw new NetworkError('断点范围无效，正在重新下载', url)
        }
        if (!response.ok || !response.body) {
          throw new NetworkError(`下载失败：HTTP ${response.status}`, url)
        }

        let append = offset > 0 && response.status === 206
        if (append) {
          const contentRange = response.headers.get('content-range')
          const match = contentRange ? /^bytes\s+(\d+)-/i.exec(contentRange) : null
          if (match && Number(match[1]) !== offset) append = false
        }
        if (offset > 0 && !append) {
          offset = 0
          meta = null
          await removePart(part, metaPath)
        }

        const etag = response.headers.get('etag') ?? undefined
        const lastModified = response.headers.get('last-modified') ?? undefined
        meta = {
          etag: etag ?? meta?.etag,
          lastModified: lastModified ?? meta?.lastModified,
          url
        }
        await writeMeta(metaPath, meta)

        const hash = createHash('sha1')
        let received = offset
        if (append) {
          for await (const chunk of createReadStream(part)) {
            if (options.signal?.aborted) throw new CancellationError()
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            hash.update(buffer)
            stall.touch()
          }
        }

        const meter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length
            hash.update(chunk)
            options.onBytes?.(chunk.length)
            stall?.touch()
            callback(null, chunk)
          }
        })

        await pipeline(
          Readable.fromWeb(response.body as never),
          meter,
          createWriteStream(part, { flags: append ? 'a' : 'w' }),
          { signal: AbortSignal.any(signals) }
        )

        if (options.size != null && received !== options.size) {
          throw new NetworkError(`文件大小校验失败（期望 ${options.size}，实际 ${received}）`, url)
        }
        const actualSha1 = hash.digest('hex')
        if (expectedSha1 && actualSha1 !== expectedSha1) {
          await removePart(part, metaPath)
          throw new NetworkError('文件 SHA1 校验失败，文件可能已损坏', url)
        }

        await fs.rm(destination, { force: true }).catch(() => undefined)
        await fs.rename(part, destination)
        await fs.rm(metaPath, { force: true }).catch(() => undefined)
        if (expectedSha1) {
          await storeInCache(expectedSha1, destination, options.size ?? received)
        }
        return
      } catch (err) {
        if (options.signal?.aborted) throw new CancellationError()
        if (stall?.signal.aborted) {
          lastError = new NetworkError('下载停滞，正在切换线路', url)
          break
        }
        lastError = friendlyError(err, url)
        attempt += 1
        if (attempt < 2) await sleep(500)
      } finally {
        stall?.clear()
        releaseHost?.()
      }
    }
    if (options.signal?.aborted) throw new CancellationError()
  }

  throw lastError ?? new NetworkError('下载失败')
}
