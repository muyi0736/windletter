import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { ModrinthProjectView, ModrinthSearchView } from '../../shared/types'
import { downloadFile, fetchJson } from './net'

const API_BASE = 'https://api.modrinth.com/v2'
const SEARCH_LIMIT = 20

interface RawHit {
  project_id?: string
  project_type?: string
  slug?: string
  title?: string
  description?: string
  author?: string
  icon_url?: string | null
  downloads?: number
  categories?: string[]
  versions?: string[]
  latest_version?: string
}

interface RawSearchResponse {
  hits?: RawHit[]
  total_hits?: number
  offset?: number
}

export interface RawVersionFile {
  url?: string
  filename?: string
  primary?: boolean
  size?: number
  hashes?: { sha1?: string; sha512?: string }
}

export interface RawVersion {
  id?: string
  name?: string
  version_number?: string
  version_type?: string
  status?: string
  date_published?: string
  game_versions?: string[]
  loaders?: string[]
  files?: RawVersionFile[]
}

export interface ModpackVersionSelection {
  versionId: string
  versionNumber: string
  name: string
  versionType: string
  gameVersion: string
  loader: 'fabric' | 'quilt'
  file: {
    url: string
    filename: string
    sha1: string | null
    size: number | null
  }
}

function pickIcon(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function strings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === 'string') : []
}

export async function searchModpacks(
  query: string,
  offset = 0,
  signal?: AbortSignal
): Promise<ModrinthSearchView> {
  const safeQuery = query.trim().slice(0, 100)
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.min(5000, Math.round(offset))) : 0
  const params = new URLSearchParams({
    query: safeQuery,
    limit: String(SEARCH_LIMIT),
    offset: String(safeOffset),
    index: safeQuery ? 'relevance' : 'downloads',
    facets: JSON.stringify([['project_type:modpack']])
  })
  const url = `${API_BASE}/search?${params.toString()}`
  const raw = await fetchJson<RawSearchResponse>([url], { signal })
  const hits: ModrinthProjectView[] = []
  for (const hit of raw.hits ?? []) {
    if (hit.project_type !== 'modpack') continue
    if (!hit.project_id || !/^[A-Za-z0-9_-]{1,64}$/.test(hit.project_id)) continue
    if (!hit.slug || !hit.title) continue
    hits.push({
      projectId: hit.project_id,
      slug: hit.slug,
      title: hit.title.slice(0, 160),
      description: (hit.description ?? '').slice(0, 600),
      author: (hit.author ?? 'Modrinth').slice(0, 80),
      iconUrl: pickIcon(hit.icon_url),
      downloads: typeof hit.downloads === 'number' ? hit.downloads : 0,
      categories: strings(hit.categories).slice(0, 8),
      gameVersions: strings(hit.versions),
      latestVersion: typeof hit.latest_version === 'string' ? hit.latest_version : null
    })
  }
  return {
    hits,
    totalHits: typeof raw.total_hits === 'number' ? raw.total_hits : hits.length,
    offset: typeof raw.offset === 'number' ? raw.offset : safeOffset
  }
}

function modrinthFileUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return null
    const host = url.hostname.toLowerCase()
    return host === 'modrinth.com' || host.endsWith('.modrinth.com') ? url.toString() : null
  } catch {
    return null
  }
}

function mrpackFile(version: RawVersion): RawVersionFile | null {
  const files = (version.files ?? []).filter((file) => {
    const name = file.filename ?? ''
    return name.toLowerCase().endsWith('.mrpack') && modrinthFileUrl(file.url)
  })
  if (!files.length) return null
  return files.find((file) => file.primary) ?? files[0]
}

export async function pickModpackVersion(
  projectId: string,
  signal?: AbortSignal
): Promise<ModpackVersionSelection> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(projectId)) throw new Error('无效的整合包标识')
  const versions = await fetchJson<RawVersion[]>([`${API_BASE}/project/${projectId}/version`], {
    signal
  })
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error('这个项目还没有可安装的版本')
  }
  const installable = versions.filter((version) => {
    const status = version.status ?? 'listed'
    return (status === 'listed' || status === 'approved') && mrpackFile(version)
  })
  if (!installable.length) throw new Error('这个项目没有提供 .mrpack 整合包文件')

  const releases = installable.filter((version) => version.version_type === 'release')
  const pool = releases.length ? releases : installable
  pool.sort((a, b) => Date.parse(b.date_published ?? '') - Date.parse(a.date_published ?? ''))
  const version = pool[0]
  const file = mrpackFile(version)
  if (!version.id || !file?.url) throw new Error('整合包版本信息不完整')

  if (!/^[A-Za-z0-9_-]{1,64}$/.test(version.id)) throw new Error('整合包版本标识异常')

  const gameVersion = strings(version.game_versions)[0]
  const loaders = strings(version.loaders).map((loader) => loader.toLowerCase())
  const loader = loaders.includes('fabric') ? 'fabric' : loaders.includes('quilt') ? 'quilt' : null
  if (!gameVersion || !loader) throw new Error('这个整合包暂不支持（需要 Fabric 或 Quilt 加载器）')

  return {
    versionId: version.id,
    versionNumber: (version.version_number ?? version.name ?? version.id).slice(0, 120),
    name: (version.name ?? version.version_number ?? '').slice(0, 160),
    versionType: version.version_type ?? 'release',
    gameVersion,
    loader,
    file: {
      url: modrinthFileUrl(file.url) as string,
      filename: (file.filename ?? 'modpack.mrpack').replace(/[^\w.\-+]/g, '_').slice(0, 160),
      sha1: typeof file.hashes?.sha1 === 'string' ? file.hashes.sha1 : null,
      size: typeof file.size === 'number' ? file.size : null
    }
  }
}

export async function downloadModpackArchive(
  selection: ModpackVersionSelection,
  tempDir: string,
  signal: AbortSignal,
  onBytes?: (bytes: number) => void
): Promise<string> {
  const destination = join(tempDir, `${selection.versionId}.mrpack`)
  await fs.mkdir(tempDir, { recursive: true })
  await downloadFile([selection.file.url], destination, {
    sha1: selection.file.sha1,
    size: selection.file.size,
    signal,
    onBytes
  })
  return destination
}
