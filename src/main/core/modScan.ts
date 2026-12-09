const BUILTIN_MOD_IDS = new Set([
  'minecraft',
  'fabricloader',
  'fabric-loader',
  'quilt_loader',
  'quilt-loader',
  'forge',
  'neoforge',
  'java',
  'javafml',
  'fml',
  'mixinextras'
])

import AdmZip from 'adm-zip'
import { inflateRawSync } from 'node:zlib'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DiagnosticIssue, InstanceLoader } from '../../shared/types'

function issue(
  id: string,
  category: DiagnosticIssue['category'],
  severity: DiagnosticIssue['severity'],
  title: string,
  detail: string,
  evidence: string[] = [],
  modFiles: string[] = []
): DiagnosticIssue {
  return { id, category, severity, title, detail, evidence, modFiles }
}

interface ModDependency {
  id: string
  range: string | null
  side: 'client' | 'server' | 'both'
}

export interface ScannedMod {
  file: string
  enabled: boolean
  id: string
  name: string
  version: string
  environment: 'client' | 'server' | 'both'
  requires: ModDependency[]
  provides: string[]
  loader: 'fabric' | 'quilt' | 'forge' | 'unknown'
}

export interface ModScan {
  mods: ScannedMod[]
  issues: DiagnosticIssue[]
}

interface ModMetadataCacheEntry {
  mtime: number
  size: number
  loader: InstanceLoader
  metadata: Omit<ScannedMod, 'file' | 'enabled'> | null
  providedIds: string[]
}

const MOD_INFO_CACHE = new Map<string, ModMetadataCacheEntry>()
const MOD_INFO_CACHE_LIMIT = 3000

export async function scanMods(gameDir: string, loader: InstanceLoader): Promise<ModScan> {
  const dir = join(gameDir, 'mods')
  let entries: string[]
  try {
    entries = await fs.readdir(dir)
  } catch {
    return { mods: [], issues: [] }
  }

  const mods: ScannedMod[] = []
  const providedIds = new Set<string>()
  const issues: DiagnosticIssue[] = []
  for (const entry of entries) {
    const lower = entry.toLowerCase()
    const enabled = lower.endsWith('.jar')
    const disabled = lower.endsWith('.jar.disabled')
    if (!enabled && !disabled) continue
    const filePath = join(dir, entry)
    let stat
    try {
      stat = await fs.stat(filePath)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    const cached = MOD_INFO_CACHE.get(filePath)
    if (
      cached &&
      cached.mtime === stat.mtimeMs &&
      cached.size === stat.size &&
      cached.loader === loader
    ) {
      if (cached.metadata) mods.push({ ...cached.metadata, file: entry, enabled })
      for (const providedId of cached.providedIds) providedIds.add(providedId)
      continue
    }

    let zip: AdmZip
    try {
      zip = new AdmZip(filePath)
    } catch (error) {
      if (enabled) issues.push(unreadableModIssue(entry, error))
      continue
    }

    let metadata: Omit<ScannedMod, 'file' | 'enabled'> | null = null
    try {
      metadata = readModMetadataFor(zip, entry, loader)
    } catch (error) {
      // 有些模组（例如 ReplayMod、Ars Nouveau）jar 内会重复打包目录条目。
      // adm-zip 出于安全考虑拒绝这种条目，但 Fabric/Forge 能正常读取；
      // 这里的失败只说明元数据扫描受限，不代表模组损坏。
      if (loader === 'forge' || loader === 'neoforge') {
        metadata = await readForgeMetadataFromFile(filePath)
      }
      if (!metadata) {
        if (enabled) issues.push(unreadableModIssue(entry, error))
        continue
      }
    }
    // 嵌套 jar 枚举可能因重复条目失败，但顶层元数据已经读到了：
    // 不能因为附属扫描失败就把这个模组本身丢掉，否则会误报它“缺失”。
    const jarProvided: string[] = []
    try {
      for (const providedId of [...readProvidedIds(zip), ...readNestedIds(zip, loader)]) {
        providedIds.add(providedId)
        jarProvided.push(providedId)
      }
    } catch {
      /* nested ids are best-effort */
    }
    if (MOD_INFO_CACHE.size >= MOD_INFO_CACHE_LIMIT) {
      const oldest = MOD_INFO_CACHE.keys().next().value
      if (oldest) MOD_INFO_CACHE.delete(oldest)
    }
    MOD_INFO_CACHE.set(filePath, {
      mtime: stat.mtimeMs,
      size: stat.size,
      loader,
      metadata,
      providedIds: jarProvided
    })
    if (!metadata) continue
    mods.push({ ...metadata, file: entry, enabled })
  }

  issues.push(...checkModDependencies(mods, providedIds))
  return { mods, issues }
}

function dependencyRange(value: unknown): string | null {
  // 数组形式可能代表多组可选范围；不做猜测，只检查明确可判定的单条范围。
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120)
  return null
}

function unreadableModIssue(file: string, error: unknown): DiagnosticIssue {
  if (error instanceof Error && /Duplicate entry name/i.test(error.message)) {
    return issue(
      'mod-scan-skipped',
      'mods',
      'info',
      '模组扫描已跳过',
      `${file} 的 jar 内含有重复的目录条目。Minecraft 和加载器通常可以正常读取它，月月月启动器只是跳过了它的元数据检查，不需要重新下载；如果游戏本身报错，再把这个文件作为排查对象。`,
      [],
      [file]
    )
  }
  return issue(
    'mod-corrupt',
    'mods',
    'error',
    '模组文件无法读取',
    `${file} 可能下载不完整或已损坏。建议重新下载这个文件，或先禁用它再启动。`,
    [],
    [file]
  )
}

function readModMetadata(zip: AdmZip, file: string): Omit<ScannedMod, 'file' | 'enabled'> | null {
  const fabric = zip.getEntry('fabric.mod.json')
  if (fabric) {
    try {
      const data = JSON.parse(fabric.getData().toString('utf8')) as {
        id?: string
        name?: string
        version?: string
        environment?: string
        depends?: Record<string, unknown>
        provides?: unknown
      }
      if (data.id) {
        return {
          id: String(data.id).toLowerCase(),
          name: String(data.name || data.id),
          version: String(data.version || ''),
          environment:
            data.environment === 'server'
              ? 'server'
              : data.environment === 'client'
                ? 'client'
                : 'both',
          requires: Object.entries(data.depends ?? {}).map(([key, value]) => ({
            id: key.toLowerCase(),
            range: dependencyRange(value),
            side: 'both' as const
          })),
          provides: Array.isArray(data.provides)
            ? data.provides
                .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
                .map((item) => item.toLowerCase())
            : [],
          loader: 'fabric'
        }
      }
    } catch {
      /* try other metadata */
    }
  }

  const quilt = zip.getEntry('quilt.mod.json')
  if (quilt) {
    try {
      const data = JSON.parse(quilt.getData().toString('utf8')) as {
        quilt_loader?: {
          id?: string
          version?: string
          metadata?: { name?: string }
          depends?: { id?: string; versions?: unknown; optional?: boolean }[]
        }
      }
      const loader = data.quilt_loader
      if (loader?.id) {
        return {
          id: String(loader.id).toLowerCase(),
          name: String(loader.metadata?.name || loader.id),
          version: String(loader.version || ''),
          environment: 'both',
          requires: (loader.depends ?? [])
            .filter((dependency) => dependency.optional !== true)
            .filter((dependency): dependency is { id: string; versions?: unknown } =>
              typeof dependency.id === 'string'
            )
            .map((dependency) => ({
              id: dependency.id.toLowerCase(),
              range: dependencyRange(dependency.versions),
              side: 'both' as const
            })),
          provides: [],
          loader: 'quilt'
        }
      }
    } catch {
      /* ignore */
    }
  }

  const forge = readForgeMetadata(zip)
  if (forge) return forge

  const legacy = zip.getEntry('mcmod.info')
  if (legacy) {
    try {
      const raw = JSON.parse(legacy.getData().toString('utf8')) as
        | { modList?: { modid?: string; name?: string; version?: string }[] }
        | { modid?: string; name?: string; version?: string }[]
      const list = Array.isArray(raw) ? raw : raw.modList ?? []
      const first = list[0]
      if (first?.modid) {
        return {
          id: String(first.modid).toLowerCase(),
          name: String(first.name || first.modid),
          version: String(first.version || ''),
          environment: 'both',
          requires: [],
          provides: [],
          loader: 'forge'
        }
      }
    } catch {
      /* ignore */
    }
  }

  return null
}

function findRawZipEntry(
  buffer: Buffer,
  targets: string[]
): { name: string; data: Buffer } | null {
  let eocd = -1
  const limit = Math.max(0, buffer.length - 65_557)
  for (let index = buffer.length - 22; index >= limit; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index
      break
    }
  }
  if (eocd < 0) return null
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    if (targets.includes(name)) {
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
        return null
      }
      const localNameLength = buffer.readUInt16LE(localOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localNameLength + localExtraLength
      const compressed = buffer.subarray(start, start + compressedSize)
      try {
        return {
          name,
          data: method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed)
        }
      } catch {
        return null
      }
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return null
}

// adm-zip 遇到重复目录条目会整体拒绝读取；这里直接按中央目录取单个
// mods.toml，避免把 Ars Nouveau 这类正常模组当成“缺失”。
async function readForgeMetadataFromFile(
  filePath: string
): Promise<Omit<ScannedMod, 'file' | 'enabled'> | null> {
  try {
    const buffer = await fs.readFile(filePath)
    const entry = findRawZipEntry(buffer, ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml'])
    if (!entry) return null
    const parsed = parseForgeToml(entry.data.toString('utf8'))
    if (!parsed.id) return null
    return {
      id: parsed.id.toLowerCase(),
      name: parsed.name || parsed.id,
      version: parsed.version,
      environment: 'both',
      requires: parsed.dependencies,
      provides: parsed.ids.slice(1).map((value) => value.toLowerCase()),
      loader: 'forge'
    }
  } catch {
    return null
  }
}

function readForgeMetadata(zip: AdmZip): Omit<ScannedMod, 'file' | 'enabled'> | null {
  for (const path of ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
    const entry = zip.getEntry(path)
    if (!entry || entry.header.size > 1_000_000) continue
    try {
      const parsed = parseForgeToml(entry.getData().toString('utf8'))
      if (parsed.id) {
        return {
          id: parsed.id.toLowerCase(),
          name: parsed.name || parsed.id,
          version: parsed.version,
          environment: 'both',
          requires: parsed.dependencies,
          provides: parsed.ids.slice(1).map((value) => value.toLowerCase()),
          loader: 'forge'
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null
}

// A multi-loader jar can carry both fabric.mod.json and mods.toml. Reading the
// Fabric file on a Forge/NeoForge instance invents dependencies (fabric-api,
// optional compat entries) that the actual loader never asks for.
function readModMetadataFor(
  zip: AdmZip,
  file: string,
  loader: InstanceLoader
): Omit<ScannedMod, 'file' | 'enabled'> | null {
  if (loader === 'forge' || loader === 'neoforge') {
    const forge = readForgeMetadata(zip)
    if (forge) return forge
  }
  return readModMetadata(zip, file)
}

function readProvidedIds(zip: AdmZip): string[] {
  const ids: string[] = []
  const fabric = zip.getEntry('fabric.mod.json')
  if (fabric) {
    try {
      const data = JSON.parse(fabric.getData().toString('utf8')) as { provides?: unknown }
      if (Array.isArray(data.provides)) {
        for (const id of data.provides) {
          if (typeof id === 'string' && id.trim()) ids.push(id.toLowerCase())
        }
      }
    } catch {
      /* ignore */
    }
  }
  const quilt = zip.getEntry('quilt.mod.json')
  if (quilt) {
    try {
      const data = JSON.parse(quilt.getData().toString('utf8')) as {
        quilt_loader?: { provides?: unknown }
      }
      const provides = data.quilt_loader?.provides
      if (Array.isArray(provides)) {
        for (const entry of provides) {
          if (typeof entry === 'string') ids.push(entry.toLowerCase())
          else if (entry && typeof entry === 'object') {
            const id = (entry as { id?: unknown }).id
            if (typeof id === 'string') ids.push(id.toLowerCase())
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  return ids
}

function readNestedIds(zip: AdmZip, loader: InstanceLoader): string[] {
  const ids: string[] = []
  let count = 0
  for (const entry of zip.getEntries()) {
    if (count >= 24) break
    if (entry.isDirectory) continue
    const name = entry.entryName.replace(/\\/g, '/')
    if (!/META-INF\/(jars|jarjar|library|libraries)\//i.test(name)) continue
    if (!name.toLowerCase().endsWith('.jar')) continue
    if (entry.header.size > 20 * 1024 * 1024) continue
    count += 1
    try {
      const nested = new AdmZip(entry.getData())
      const metadata = readModMetadataFor(nested, name, loader)
      if (metadata?.id) ids.push(metadata.id, ...metadata.provides)
    } catch {
      /* ignore nested malformed jar */
    }
  }
  return ids
}

function parseForgeToml(text: string): {
  id: string
  ids: string[]
  name: string
  version: string
  dependencies: ModDependency[]
} {
  let id = ''
  const ids: string[] = []
  let name = ''
  let version = ''
  const dependencies: ModDependency[] = []
  let section: 'mods' | 'dependencies' | null = null
  let dependencyId = ''
  let dependencyRange: string | null = null
  let dependencySide: ModDependency['side'] = 'both'
  let dependencyRequired = true
  let dependencySeen = false

  const finishDependency = () => {
    if (dependencyId && dependencyRequired) {
      dependencies.push({
        id: dependencyId.toLowerCase(),
        range: dependencyRange,
        side: dependencySide
      })
    }
    dependencyId = ''
    dependencyRange = null
    dependencySide = 'both'
    dependencyRequired = true
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[[mods]]')) {
      section = 'mods'
      continue
    }
    if (line.startsWith('[[dependencies.')) {
      if (section === 'dependencies' && dependencySeen) finishDependency()
      section = 'dependencies'
      dependencySeen = false
      continue
    }
    if (/^\[\[.*\]\]$/.test(line) || /^\[.*\]$/.test(line)) {
      if (section === 'dependencies' && dependencySeen) finishDependency()
      section = null
      continue
    }

    if (section === 'mods') {
      const modId = line.match(/^modId\s*=\s*["']([^"']+)["']/)
      if (modId) {
        if (!id) id = modId[1]
        ids.push(modId[1])
      }
      const displayName = line.match(/^displayName\s*=\s*["']([^"']+)["']/)
      if (displayName && !name) name = displayName[1]
      const modVersion = line.match(/^version\s*=\s*["']([^"']+)["']/)
      if (modVersion && !version) version = modVersion[1]
      continue
    }

    if (section === 'dependencies') {
      const depId = line.match(/^modId\s*=\s*["']([^"']+)["']/)
      if (depId) {
        if (dependencySeen) finishDependency()
        dependencyId = depId[1]
        dependencySeen = true
      }
      const range = line.match(/^versionRange\s*=\s*["']([^"']+)["']/)
      if (range) dependencyRange = range[1]
      const side = line.match(/^side\s*=\s*["']([^"']+)["']/i)
      if (side) {
        const value = side[1].toUpperCase()
        dependencySide = value === 'SERVER' ? 'server' : value === 'CLIENT' ? 'client' : 'both'
      }
      if (/^mandatory\s*=\s*false/i.test(line)) dependencyRequired = false
      // NeoForge 的 incompatible/discouraged 表示“存在时需注意”，不是前置；
      // 当成缺失前置会误报大量条目（例如 All The Leaks 的兼容性声明）。
      if (/^type\s*=\s*["'](?:optional|incompatible|discouraged)["']/i.test(line)) {
        dependencyRequired = false
      }
      if (/^type\s*=\s*["']required["']/i.test(line)) dependencyRequired = true
    }
  }
  if (section === 'dependencies' && dependencySeen) finishDependency()

  return { id, ids, name, version, dependencies }
}

function checkModDependencies(
  mods: ScannedMod[],
  providedIds: Set<string>
): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = []
  const enabled = mods.filter((mod) => mod.enabled)
  const clientEnabled = enabled.filter((mod) => mod.environment !== 'server')
  const byId = new Map<string, ScannedMod[]>()
  for (const mod of mods) {
    if (!mod.id) continue
    const list = byId.get(mod.id) ?? []
    list.push(mod)
    byId.set(mod.id, list)
  }

  for (const [id, list] of byId) {
    const active = list.filter((mod) => mod.enabled && mod.environment !== 'server')
    if (active.length <= 1) continue
    issues.push(
      issue(
        'mod-duplicate',
        'mods',
        'warning',
        `模组 ID 重复：${id}`,
        '同一个模组 ID 出现在多个文件中。部分加载器会警告并跳过其中一个，部分版本会拒绝启动；建议只保留一个版本。',
        active.map((mod) => mod.file),
        active.map((mod) => mod.file)
      )
    )
  }

  const availableIds = new Set([
    ...byId.keys(),
    ...providedIds,
    ...mods.flatMap((mod) => mod.provides),
    ...BUILTIN_MOD_IDS
  ])
  const hasFabricApi = availableIds.has('fabric-api')
  const missing = new Map<string, ScannedMod[]>()
  const disabledOnly = new Map<string, ScannedMod[]>()
  const mismatched: { dependency: string; range: string; installed: string; source: ScannedMod }[] = []

  for (const mod of clientEnabled) {
    for (const dependency of mod.requires) {
      if (!dependency.id || BUILTIN_MOD_IDS.has(dependency.id)) continue
      if (dependency.side === 'server') continue
      if (dependency.id.startsWith('fabric-') && hasFabricApi) continue
      if (dependency.id === 'fabric-api' && !hasFabricApi) {
        const from = missing.get(dependency.id) ?? []
        from.push(mod)
        missing.set(dependency.id, from)
        continue
      }
      const installed = byId.get(dependency.id)
      if (availableIds.has(dependency.id)) {
        if (installed?.length && !installed.some((entry) => entry.enabled)) {
          const from = disabledOnly.get(dependency.id) ?? []
          from.push(mod)
          disabledOnly.set(dependency.id, from)
        } else if (dependency.range && installed?.length) {
          const installedVersion = installed.find((entry) => entry.enabled)?.version ?? ''
          const satisfied = satisfiesVersion(installedVersion, dependency.range)
          if (satisfied === false) {
            mismatched.push({
              dependency: dependency.id,
              range: dependency.range,
              installed: installedVersion,
              source: mod
            })
          }
        }
        continue
      }
      const from = missing.get(dependency.id) ?? []
      from.push(mod)
      missing.set(dependency.id, from)
    }
  }

  const fabricApiSources = missing.get('fabric-api')
  if (fabricApiSources) {
    issues.push(
      issue(
        'mod-missing-fabric-api',
        'mods',
        'error',
        '缺少 Fabric API',
        `${fabricApiSources.map((mod) => mod.name || mod.file).slice(0, 3).join('、')} 需要 Fabric API，但 mods 目录里没有找到。`,
        fabricApiSources.slice(0, 6).map((mod) => mod.file)
      )
    )
    missing.delete('fabric-api')
  }
  if (missing.size > 0) {
    const lines = [...missing.entries()]
      .slice(0, 10)
      .map(
        ([dependency, sources]) =>
          `${dependency} ← ${sources
            .slice(0, 3)
            .map((mod) => mod.name || mod.file)
            .join('、')}`
      )
    issues.push(
      issue(
        'mod-missing-dependencies',
        'mods',
        'warning',
        `有 ${missing.size} 个前置没有直接找到`,
        '这些 ID 可能由 Jar-in-Jar 或 Fabric API 提供，也可能是真的缺少。如果游戏启动时报缺少前置，再按日志里的模组名处理。',
        lines
      )
    )
  }
  for (const [dependency, sources] of disabledOnly) {
    const installed = (byId.get(dependency) ?? []).filter((mod) => !mod.enabled)
    issues.push(
      issue(
        `mod-disabled-${dependency}`,
        'mods',
        'warning',
        `前置模组被禁用：${dependency}`,
        `${sources.map((mod) => mod.name || mod.file).slice(0, 3).join('、')} 需要 ${dependency}，但它当前是禁用状态。请到内容管理里重新启用它。`,
        installed.map((mod) => mod.file)
      )
    )
  }
  if (mismatched.length > 0) {
    const unique = [...new Map(mismatched.map((entry) => [entry.dependency, entry])).values()]
    issues.push(
      issue(
        'mod-version-mismatch',
        'mods',
        'warning',
        `有 ${unique.length} 个前置版本可能不匹配`,
        '已安装的前置版本可能不满足模组声明的范围。如果游戏能正常启动，可以先保留；出现 NoSuchMethodError 等异常时再检查。',
        unique
          .slice(0, 8)
          .map(
            (entry) =>
              `${entry.dependency}：已安装 ${entry.installed || '未知'}，需要 ${entry.range}（来自 ${entry.source.name || entry.source.file}）`
          )
      )
    )
  }

  return issues
}

function satisfiesVersion(version: string, range: string): boolean | null {
  const trimmed = range.trim()
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'any') return true
  if (/[|,()[\]]/.test(trimmed)) return null
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  if (!tokens.length) return true
  const current = parseVersion(version)
  if (!current) return null
  let checked = false
  for (const token of tokens) {
    const match = token.match(/^(>=|<=|>|<|=|~|\^)(.+)$/)
    // Maven/Forge 里不带括号和操作符的裸版本是“软要求”，通常表示最低版本；
    // 按精确相等比较会把正常的新版本误报成不匹配。
    const operator = match?.[1] ?? '>='
    const targetText = match?.[2] ?? token
    // 部分整合包把 CurseForge 项目 ID 写进 versionRange（如 8321864），
    // 这不是版本号，无法比较，按未知处理而不是报“版本不匹配”。
    if (!match && /^\d{5,}$/.test(targetText)) return null
    if (!/^\d/.test(targetText)) return null
    const target = parseVersion(targetText)
    if (!target) return null
    checked = true
    const comparison = compareVersion(current, target)
    if (operator === '>=' && comparison < 0) return false
    if (operator === '<=' && comparison > 0) return false
    if (operator === '>' && comparison <= 0) return false
    if (operator === '<' && comparison >= 0) return false
    if (operator === '=' && comparison !== 0) return false
    if (operator === '~') {
      if (comparison < 0) return false
      if (current[0] !== target[0]) return false
      if ((current[1] ?? 0) !== (target[1] ?? 0)) return false
    }
    if (operator === '^') {
      if (comparison < 0) return false
      if (current[0] !== target[0]) return false
    }
  }
  return checked ? true : null
}

function parseVersion(value: string): [number, number, number] | null {
  const match = value
    .trim()
    .match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$/i)
  if (!match) return null
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

function compareVersion(
  left: [number, number, number],
  right: [number, number, number]
): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

