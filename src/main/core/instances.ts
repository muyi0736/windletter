import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  InstanceLoader,
  InstanceSource,
  InstanceSummary
} from '../../shared/types'
import { getConfigDir } from './config'
import { pathExists, safeJoin, writeFileAtomic } from './version'

const INSTANCE_ID = /^[a-z0-9][a-z0-9-]{1,63}$/
const SAFE_VERSION = /^[A-Za-z0-9._+\-]{1,128}$/
const LOADERS: InstanceLoader[] = ['fabric', 'quilt', 'vanilla']
const SOURCES: InstanceSource[] = ['local', 'modrinth']

interface StoredInstance extends InstanceSummary {
  schemaVersion: 1
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function safeIconUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

export function requireInstanceId(value: unknown): string {
  if (typeof value !== 'string' || !INSTANCE_ID.test(value)) throw new Error('无效的实例标识')
  return value
}

export function getInstancesRoot(): string {
  return join(getConfigDir(), 'instances')
}

export function getInstanceDir(id: string): string {
  return safeJoin(getInstancesRoot(), requireInstanceId(id))
}

export function getInstanceMinecraftDir(id: string): string {
  return join(getInstanceDir(id), 'minecraft')
}

function normalize(raw: unknown, folderId: string): StoredInstance | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<StoredInstance>
  const id = typeof value.id === 'string' ? value.id : folderId
  if (!INSTANCE_ID.test(id)) return null
  const gameVersion = typeof value.gameVersion === 'string' ? value.gameVersion : ''
  const versionId = typeof value.versionId === 'string' ? value.versionId : ''
  if (!SAFE_VERSION.test(gameVersion) || !SAFE_VERSION.test(versionId)) return null
  const loader = LOADERS.includes(value.loader as InstanceLoader)
    ? (value.loader as InstanceLoader)
    : 'vanilla'
  const loaderVersion =
    typeof value.loaderVersion === 'string' && SAFE_VERSION.test(value.loaderVersion)
      ? value.loaderVersion
      : null
  const source = SOURCES.includes(value.source as InstanceSource)
    ? (value.source as InstanceSource)
    : 'local'
  const javaMajor =
    typeof value.javaMajor === 'number' && Number.isFinite(value.javaMajor)
      ? Math.round(value.javaMajor)
      : null
  return {
    schemaVersion: 1,
    id,
    name: cleanText(value.name, 120) || `整合包 ${id}`,
    summary: cleanText(value.summary, 600),
    iconUrl: safeIconUrl(value.iconUrl),
    gameVersion,
    loader,
    loaderVersion,
    versionId,
    javaMajor,
    modCount:
      typeof value.modCount === 'number' && Number.isFinite(value.modCount)
        ? Math.max(0, Math.round(value.modCount))
        : 0,
    source,
    projectId:
      typeof value.projectId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.projectId)
        ? value.projectId
        : null,
    lastPlayed:
      typeof value.lastPlayed === 'number' && Number.isFinite(value.lastPlayed)
        ? value.lastPlayed
        : null,
    installedAt:
      typeof value.installedAt === 'number' && Number.isFinite(value.installedAt)
        ? value.installedAt
        : Date.now()
  }
}

async function readInstanceFolder(id: string): Promise<StoredInstance | null> {
  try {
    const text = await fs.readFile(join(getInstanceDir(id), 'instance.json'), 'utf8')
    const normalized = normalize(JSON.parse(text), id)
    if (!normalized) return null
    return { ...normalized, id }
  } catch {
    return null
  }
}

export async function listInstances(): Promise<InstanceSummary[]> {
  let entries
  try {
    entries = await fs.readdir(getInstancesRoot(), { withFileTypes: true })
  } catch {
    return []
  }
  const result: InstanceSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !INSTANCE_ID.test(entry.name)) continue
    const instance = await readInstanceFolder(entry.name)
    if (instance) {
      const { schemaVersion: _schemaVersion, ...view } = instance
      result.push(view)
    }
  }
  result.sort((a, b) => {
    const timeA = a.lastPlayed ?? a.installedAt
    const timeB = b.lastPlayed ?? b.installedAt
    return timeB - timeA
  })
  return result
}

export async function getInstance(id: string): Promise<InstanceSummary> {
  const instance = await readInstanceFolder(requireInstanceId(id))
  if (!instance) throw new Error('实例不存在或已损坏')
  const { schemaVersion: _schemaVersion, ...view } = instance
  return view
}

export async function writeInstance(record: InstanceSummary): Promise<void> {
  const stored: StoredInstance = { schemaVersion: 1, ...record }
  await fs.mkdir(getInstanceDir(record.id), { recursive: true })
  await writeFileAtomic(
    join(getInstanceDir(record.id), 'instance.json'),
    JSON.stringify(stored, null, 2)
  )
}

export async function deleteInstance(id: string): Promise<void> {
  const dir = getInstanceDir(id)
  if (!(await pathExists(dir))) throw new Error('实例不存在')
  await fs.rm(dir, { recursive: true, force: true })
}

export async function markInstancePlayed(id: string): Promise<void> {
  try {
    const instance = await getInstance(id)
    await writeInstance({ ...instance, lastPlayed: Date.now() })
  } catch {
    /* 实例记录不可写时不阻塞启动 */
  }
}

export function makeInstanceId(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36)
  const prefix = base || 'modpack'
  return `${prefix}-${randomBytes(3).toString('hex')}`
}

export async function countMods(minecraftDir: string): Promise<number> {
  try {
    const entries = await fs.readdir(join(minecraftDir, 'mods'))
    return entries.filter((entry) => entry.toLowerCase().endsWith('.jar')).length
  } catch {
    return 0
  }
}
