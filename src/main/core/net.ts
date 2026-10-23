import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const USER_AGENT = 'CyanCraftLauncher/0.2.0'
const JSON_TIMEOUT = 30_000
const FILE_TIMEOUT = 5 * 60_000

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

export interface DownloadOptions {
  sha1?: string | null
  size?: number | null
  signal?: AbortSignal
  onBytes?: (bytes: number) => void
}

export async function downloadFile(urls: string[], destination: string, options: DownloadOptions = {}): Promise<void> {
  await fs.mkdir(dirname(destination), { recursive: true })
  let lastError: Error | null = null

  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const temp = `${destination}.part`
      try {
        if (options.signal?.aborted) throw new CancellationError()
        const response = await fetch(url, {
          headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
          signal: combinedSignal(options.signal, FILE_TIMEOUT)
        })
        if (!response.ok || !response.body) {
          throw new NetworkError(`下载失败：HTTP ${response.status}`, url)
        }
        const hash = createHash('sha1')
        let received = 0
        const meter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length
            hash.update(chunk)
            options.onBytes?.(chunk.length)
            callback(null, chunk)
          }
        })
        await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(temp), {
          signal: options.signal
        })

        if (options.size != null && received !== options.size) {
          throw new NetworkError(`文件大小校验失败（期望 ${options.size}，实际 ${received}）`, url)
        }
        const actualSha1 = hash.digest('hex')
        if (options.sha1 && actualSha1.toLowerCase() !== options.sha1.toLowerCase()) {
          throw new NetworkError('文件 SHA1 校验失败，文件可能已损坏', url)
        }

        await fs.rm(destination, { force: true }).catch(() => undefined)
        await fs.rename(temp, destination)
        return
      } catch (err) {
        await fs.rm(temp, { force: true }).catch(() => undefined)
        if (options.signal?.aborted) throw new CancellationError()
        lastError = friendlyError(err, url)
        if (attempt === 0) await sleep(500)
      }
    }
  }
  throw lastError ?? new NetworkError('下载失败')
}
