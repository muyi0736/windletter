import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { getConfigDir } from './config'

interface CacheEntry {
  t: string
  u: number
}

interface CacheFile {
  version: 1
  entries: Record<string, CacheEntry>
}

const MAX_ENTRIES = 200_000
const MAX_TEXT = 4000
const SAVE_DELAY_MS = 500

let cache: CacheFile | null = null
let loading: Promise<CacheFile> | null = null
let saveTimer: NodeJS.Timeout | null = null

function cachePath(): string {
  return join(getConfigDir(), 'translation-cache.json')
}

function cacheKey(model: string, text: string): string {
  return createHash('sha1')
    .update(model)
    .update('\u0000')
    .update('zh_CN')
    .update('\u0000')
    .update(text)
    .digest('hex')
}

async function loadCache(): Promise<CacheFile> {
  if (cache) return cache
  if (!loading) {
    loading = (async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(cachePath(), 'utf8')) as Partial<CacheFile>
        const entries =
          parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object'
            ? parsed.entries
            : {}
        cache = { version: 1, entries }
      } catch {
        cache = { version: 1, entries: {} }
      }
      return cache
    })()
  }
  return loading
}

function scheduleSave(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    void flushCache()
  }, SAVE_DELAY_MS)
}

export async function flushCache(): Promise<void> {
  if (!cache) return
  const path = cachePath()
  const tmp = `${path}.tmp`
  try {
    await fs.mkdir(getConfigDir(), { recursive: true })
    await fs.writeFile(tmp, JSON.stringify(cache), 'utf8')
    await fs.rename(tmp, path)
  } catch {
    /* cache is best-effort; translation still works without it */
  }
}

export async function getCachedTranslations(
  model: string,
  texts: string[]
): Promise<Record<string, string>> {
  const data = await loadCache()
  const now = Date.now()
  const out: Record<string, string> = {}
  let touched = false
  for (const text of texts) {
    if (typeof text !== 'string' || !text || text.length > MAX_TEXT) continue
    const entry = data.entries[cacheKey(model, text)]
    if (!entry || typeof entry.t !== 'string') continue
    out[text] = entry.t
    entry.u = now
    touched = true
  }
  if (touched) scheduleSave()
  return out
}

export async function putCachedTranslations(
  model: string,
  items: Array<{ text: string; translated: string }>
): Promise<number> {
  const data = await loadCache()
  const now = Date.now()
  let added = 0
  for (const item of items) {
    const text = typeof item?.text === 'string' ? item.text : ''
    const translated = typeof item?.translated === 'string' ? item.translated : ''
    if (!text || !translated || text.length > MAX_TEXT) continue
    const key = cacheKey(model, text)
    const prev = data.entries[key]
    if (!prev || prev.t !== translated) {
      data.entries[key] = { t: translated, u: now }
      added += 1
    } else {
      prev.u = now
    }
  }
  if (added > 0) {
    const keys = Object.keys(data.entries)
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => data.entries[a].u - data.entries[b].u)
      const drop = keys.length - MAX_ENTRIES
      for (let index = 0; index < drop; index += 1) delete data.entries[keys[index]]
    }
    scheduleSave()
  }
  return added
}