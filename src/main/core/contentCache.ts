import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'

const SHA1 = /^[0-9a-f]{40}$/i

let cacheRoot: string | null = null
const pendingStores = new Map<string, Promise<void>>()

export function setContentCacheDir(dir: string | null): void {
  cacheRoot = dir
  if (dir) void fs.mkdir(dir, { recursive: true }).catch(() => undefined)
}

export function getContentCacheDir(): string | null {
  return cacheRoot
}

function objectPath(sha1: string): string | null {
  if (!cacheRoot || !SHA1.test(sha1)) return null
  const hash = sha1.toLowerCase()
  return join(cacheRoot, hash.slice(0, 2), hash)
}

export async function hashFile(
  path: string,
  signal?: AbortSignal
): Promise<{ sha1: string; size: number } | null> {
  try {
    const hash = createHash('sha1')
    let size = 0
    for await (const chunk of createReadStream(path)) {
      if (signal?.aborted) return null
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      hash.update(buffer)
      size += buffer.length
    }
    return { sha1: hash.digest('hex'), size }
  } catch {
    return null
  }
}

/**
 * 尝试从全局 SHA1 缓存把文件链接到目标位置。
 * 同卷优先硬链接，不额外占空间；跨卷退化为复制。
 */
export async function linkFromCache(
  sha1: string,
  destination: string,
  expectedSize?: number | null
): Promise<boolean> {
  const object = objectPath(sha1)
  if (!object) return false
  try {
    const stat = await fs.stat(object)
    if (stat.size <= 0) return false
    if (expectedSize != null && stat.size !== expectedSize) {
      await fs.rm(object, { force: true }).catch(() => undefined)
      return false
    }
    await fs.mkdir(dirname(destination), { recursive: true })
    await fs.rm(destination, { force: true }).catch(() => undefined)
    try {
      await fs.link(object, destination)
      return true
    } catch {
      try {
        await fs.copyFile(object, destination)
        return true
      } catch {
        return false
      }
    }
  } catch {
    return false
  }
}

/**
 * 下载并校验完成后写入全局缓存。相同 SHA1 的并发写入会被合并。
 */
export async function storeInCache(
  sha1: string,
  source: string,
  expectedSize?: number | null
): Promise<void> {
  const object = objectPath(sha1)
  if (!object) return
  const key = sha1.toLowerCase()
  const pending = pendingStores.get(key)
  if (pending) {
    await pending
    return
  }

  const task = (async () => {
    try {
      const existing = await fs.stat(object)
      if (existing.size > 0 && (expectedSize == null || existing.size === expectedSize)) return
      await fs.rm(object, { force: true }).catch(() => undefined)
    } catch {
      /* cache miss */
    }

    try {
      const sourceStat = await fs.stat(source)
      if (sourceStat.size <= 0) return
      if (expectedSize != null && sourceStat.size !== expectedSize) return
      await fs.mkdir(dirname(object), { recursive: true })
      try {
        await fs.link(source, object)
        return
      } catch {
        /* 跨卷或文件系统不支持硬链接，退化为复制 */
      }
      const temp = `${object}.${process.pid}.${Date.now()}.tmp`
      try {
        await fs.copyFile(source, temp)
        await fs.rename(temp, object)
      } catch {
        await fs.rm(temp, { force: true }).catch(() => undefined)
      }
    } catch {
      /* 缓存失败不影响下载结果 */
    }
  })()

  pendingStores.set(key, task)
  try {
    await task
  } finally {
    pendingStores.delete(key)
  }
}
