import AdmZip from 'adm-zip'
import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { constants as fsConstants, promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import os from 'node:os'
import type {
  CrashReportView,
  DiagnosticIssue,
  DiagnosticReport,
  InstanceLoader,
  InstanceSummary,
  JavaInfo,
  KnownGoodSnapshot,
  ModFingerprintDiff
} from '../../shared/types'
import { getSettings } from './config'
import { availablePhysicalMemoryMb, computeAutoMemoryMb } from './autoMemory'
import { getInstance, getInstanceDir, getInstanceGameDir } from './instances'
import { type ModScan, type ScannedMod } from './modScan'
import { scanModsIsolated } from './modScanService'
import { detectJava } from './java'
import { resolveVersion, type ResolvedVersion } from './version'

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

interface ModSnapshot {
  file: string
  size: number
  enabled: boolean
}

interface StoredKnownGood {
  fingerprint: string
  recordedAt: number
  mods: ModSnapshot[]
  gameVersion: string
  loader: InstanceLoader
  loaderVersion: string | null
  javaMajor: number | null
  memoryMb: number
}

interface StoredDiagnosticState {
  version: 1
  knownGood: StoredKnownGood | null
  ignored: { issueId: string; fingerprint: string; recordedAt: number }[]
}

interface CrashRead {
  file: string
  createdAt: number
  text: string
}

function statePath(instanceId: string): string {
  return join(getInstanceDir(instanceId), 'diagnostics.json')
}

async function loadDiagnosticState(instanceId: string): Promise<StoredDiagnosticState> {
  try {
    const raw = JSON.parse(await fs.readFile(statePath(instanceId), 'utf8')) as Partial<StoredDiagnosticState>
    const known = raw.knownGood
    const knownGood: StoredKnownGood | null =
      known &&
      typeof known === 'object' &&
      typeof known.fingerprint === 'string' &&
      typeof known.recordedAt === 'number' &&
      Array.isArray(known.mods) &&
      typeof known.gameVersion === 'string' &&
      typeof known.loader === 'string'
        ? {
            fingerprint: known.fingerprint,
            recordedAt: known.recordedAt,
            mods: known.mods
              .filter(
                (entry): entry is ModSnapshot =>
                  Boolean(entry) &&
                  typeof entry.file === 'string' &&
                  typeof entry.size === 'number' &&
                  typeof entry.enabled === 'boolean'
              )
              .map((entry) => ({ file: entry.file, size: entry.size, enabled: entry.enabled })),
            gameVersion: known.gameVersion,
            loader: known.loader as InstanceLoader,
            loaderVersion:
              typeof known.loaderVersion === 'string' ? known.loaderVersion : null,
            javaMajor: typeof known.javaMajor === 'number' ? known.javaMajor : null,
            memoryMb: typeof known.memoryMb === 'number' ? known.memoryMb : 0
          }
        : null
    const ignored = Array.isArray(raw.ignored)
      ? raw.ignored
          .filter(
            (entry): entry is { issueId: string; fingerprint: string; recordedAt: number } =>
              Boolean(entry) &&
              typeof entry.issueId === 'string' &&
              typeof entry.fingerprint === 'string' &&
              typeof entry.recordedAt === 'number'
          )
          .slice(-60)
      : []
    return { version: 1, knownGood, ignored }
  } catch {
    return { version: 1, knownGood: null, ignored: [] }
  }
}

async function saveDiagnosticState(instanceId: string, state: StoredDiagnosticState): Promise<void> {
  const path = statePath(instanceId)
  await fs.mkdir(getInstanceDir(instanceId), { recursive: true })
  const tmp = `${path}.tmp`
  await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8')
  await fs.rename(tmp, path)
}

async function collectModSnapshot(gameDir: string): Promise<ModSnapshot[]> {
  const dir = join(gameDir, 'mods')
  let entries: string[]
  try {
    entries = await fs.readdir(dir)
  } catch {
    return []
  }
  const snapshot: ModSnapshot[] = []
  for (const file of entries) {
    const lower = file.toLowerCase()
    const enabled = lower.endsWith('.jar')
    const disabled = lower.endsWith('.jar.disabled')
    if (!enabled && !disabled) continue
    try {
      const stat = await fs.stat(join(dir, file))
      if (!stat.isFile()) continue
      snapshot.push({ file, size: stat.size, enabled })
    } catch {
      /* ignore */
    }
  }
  snapshot.sort((left, right) => left.file.localeCompare(right.file))
  return snapshot
}

function buildFingerprint(
  instance: InstanceSummary,
  settings: ReturnType<typeof getSettings>,
  snapshot: ModSnapshot[]
): string {
  const memory =
    instance.memoryAuto !== false ? 'auto' : instance.memoryMb ?? settings.maxMemoryMb
  const args = [settings.extraJvmArgs, instance.extraJvmArgs ?? '']
    .filter((value) => value.trim())
    .join(' ')
  const lines = [
    `version:${instance.versionId}`,
    `game:${instance.gameVersion}`,
    `loader:${instance.loader}`,
    `loaderVersion:${instance.loaderVersion ?? ''}`,
    `java:${instance.javaMajor ?? ''}`,
    `memory:${memory}`,
    `args:${args}`,
    ...snapshot.map((mod) => `mod:${mod.file}:${mod.size}:${mod.enabled ? 1 : 0}`)
  ]
  return createHash('sha1').update(lines.join('\n')).digest('hex')
}

function diffSnapshots(previous: ModSnapshot[], current: ModSnapshot[]): ModFingerprintDiff {
  const previousMap = new Map(previous.map((mod) => [mod.file, mod]))
  const currentMap = new Map(current.map((mod) => [mod.file, mod]))
  const added = current.filter((mod) => !previousMap.has(mod.file)).map((mod) => mod.file)
  const removed = previous.filter((mod) => !currentMap.has(mod.file)).map((mod) => mod.file)
  const changed = current
    .filter((mod) => {
      const old = previousMap.get(mod.file)
      return Boolean(old && (old.size !== mod.size || old.enabled !== mod.enabled))
    })
    .map((mod) => mod.file)
  return {
    added: added.slice(0, 60),
    removed: removed.slice(0, 60),
    changed: changed.slice(0, 60)
  }
}

function knownGoodView(record: StoredKnownGood | null): KnownGoodSnapshot | null {
  if (!record) return null
  return {
    fingerprint: record.fingerprint,
    recordedAt: record.recordedAt,
    modCount: record.mods.length,
    gameVersion: record.gameVersion,
    loader: record.loader,
    javaMajor: record.javaMajor,
    memoryMb: record.memoryMb
  }
}

export async function markKnownGood(instanceId: string): Promise<KnownGoodSnapshot> {
  const instance = await getInstance(instanceId)
  const settings = getSettings()
  const gameDir = await getInstanceGameDir(instance.id)
  const snapshot = await collectModSnapshot(gameDir)
  const fingerprint = buildFingerprint(instance, settings, snapshot)
  const state = await loadDiagnosticState(instance.id)
  const unchanged = state.knownGood?.fingerprint === fingerprint
  state.knownGood = {
    fingerprint,
    recordedAt: Date.now(),
    mods: snapshot,
    gameVersion: instance.gameVersion,
    loader: instance.loader,
    loaderVersion: instance.loaderVersion,
    javaMajor: instance.javaMajor,
    memoryMb:
      instance.memoryAuto !== false
        ? computeAutoMemoryMb({
            modCount: snapshot.filter((mod) => mod.enabled).length,
            loader: instance.loader,
            availableMb: availablePhysicalMemoryMb(),
            totalMb: Math.floor(os.totalmem() / 1024 / 1024)
          })
        : instance.memoryMb ?? settings.maxMemoryMb
  }
  if (!unchanged) state.ignored = []
  await saveDiagnosticState(instance.id, state)
  return knownGoodView(state.knownGood) as KnownGoodSnapshot
}

export async function ignoreIssue(instanceId: string, issueId: string): Promise<void> {
  if (typeof issueId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(issueId)) {
    throw new Error('无效的问题标识')
  }
  const instance = await getInstance(instanceId)
  const settings = getSettings()
  const gameDir = await getInstanceGameDir(instance.id)
  const snapshot = await collectModSnapshot(gameDir)
  const fingerprint = buildFingerprint(instance, settings, snapshot)
  const state = await loadDiagnosticState(instance.id)
  if (!state.ignored.some((entry) => entry.issueId === issueId && entry.fingerprint === fingerprint)) {
    state.ignored.push({ issueId, fingerprint, recordedAt: Date.now() })
    state.ignored = state.ignored.slice(-60)
    await saveDiagnosticState(instance.id, state)
  }
}

export async function clearIgnored(instanceId: string): Promise<void> {
  const instance = await getInstance(instanceId)
  const state = await loadDiagnosticState(instance.id)
  if (state.ignored.length === 0) return
  state.ignored = []
  await saveDiagnosticState(instance.id, state)
}

export async function runDiagnostics(instanceId: string): Promise<DiagnosticReport> {
  const instance = await getInstance(instanceId)
  const settings = getSettings()
  const gameDir = await getInstanceGameDir(instance.id)
  const baseDir = instance.external?.baseDir ?? instance.baseDir ?? settings.gameDir
  const diagnosticState = await loadDiagnosticState(instance.id)
  const modSnapshot = await collectModSnapshot(gameDir)
  const fingerprint = buildFingerprint(instance, settings, modSnapshot)
  const knownGoodMatch = Boolean(
    diagnosticState.knownGood && diagnosticState.knownGood.fingerprint === fingerprint
  )
  const changes =
    diagnosticState.knownGood && !knownGoodMatch
      ? diffSnapshots(diagnosticState.knownGood.mods, modSnapshot)
      : null

  let resolved: ResolvedVersion | null = null
  const issues: DiagnosticIssue[] = []

  try {
    resolved = await resolveVersion(baseDir, instance.versionId)
  } catch (error) {
    issues.push(
      issue(
        'files-version',
        'files',
        'error',
        '版本文件缺失或损坏',
        `${error instanceof Error ? error.message : '无法读取版本配置'}。请尝试在实例管理里执行「补全文件」，或重新安装该实例。`,
        []
      )
    )
  }

  const scan = await scanModsIsolated(gameDir, instance.loader)
  issues.push(...scan.issues)
  const enabledMods = scan.mods.filter((mod) => mod.enabled)

  await checkJava(instance, baseDir, settings, resolved, enabledMods, issues)
  const effectiveMemoryMb =
    instance.memoryAuto !== false
      ? computeAutoMemoryMb({
          modCount: enabledMods.length,
          loader: instance.loader,
          availableMb: availablePhysicalMemoryMb(),
          totalMb: Math.floor(os.totalmem() / 1024 / 1024)
        })
      : instance.memoryMb ?? settings.maxMemoryMb
  checkMemory(instance, settings, enabledMods.length, issues, effectiveMemoryMb)
  await checkGameFiles(instance, gameDir, baseDir, resolved, issues)
  checkModConflicts(scan.mods, issues)

  const crash = await analyzeLatestCrash(gameDir, scan.mods)
  const adjustedIssues = issues.map((item): DiagnosticIssue => {
    if (!knownGoodMatch || item.category !== 'mods') return item
    return {
      ...item,
      severity: 'info',
      detail: `${item.detail}

上次成功启动时也是同一组模组，加载器已经容忍了这条规则；当前只作为提示保留。`
    }
  })
  const ignoredIds = new Set(
    diagnosticState.ignored
      .filter((entry) => entry.fingerprint === fingerprint)
      .map((entry) => entry.issueId)
  )
  const visibleIssues = adjustedIssues
    .filter((item) => !ignoredIds.has(item.id))
    .sort((left, right) => severityRank(right.severity) - severityRank(left.severity))
  const ignoredCount = adjustedIssues.length - visibleIssues.length
  const allIssues = [...visibleIssues, ...(crash?.issues ?? [])]
  allIssues.sort((left, right) => severityRank(right.severity) - severityRank(left.severity))

  return {
    instanceId: instance.id,
    instanceName: instance.name,
    checkedAt: Date.now(),
    status: allIssues.some((item) => item.severity === 'error')
      ? 'error'
      : allIssues.some((item) => item.severity === 'warning')
        ? 'warning'
        : 'healthy',
    fingerprint,
    knownGood: knownGoodView(diagnosticState.knownGood),
    knownGoodMatch,
    changes,
    ignoredCount,
    issues: visibleIssues,
    crash
  }
}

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

function severityRank(severity: DiagnosticIssue['severity']): number {
  return severity === 'error' ? 3 : severity === 'warning' ? 2 : 1
}

function highestModJavaRequirement(
  mods: ScannedMod[]
): { major: number; mod: ScannedMod } | null {
  let best: { major: number; mod: ScannedMod } | null = null
  for (const mod of mods) {
    if (!mod.enabled || mod.environment === 'server') continue
    for (const dependency of mod.requires) {
      if (dependency.id !== 'java' || !dependency.range) continue
      const match =
        dependency.range.match(/>=\s*(\d+)/) ?? dependency.range.match(/(\d+)/)
      if (!match) continue
      const major = Number(match[1])
      if (!Number.isFinite(major) || major <= 0) continue
      if (!best || major > best.major) best = { major, mod }
    }
  }
  return best
}

async function checkJava(
  instance: InstanceSummary,
  baseDir: string,
  settings: ReturnType<typeof getSettings>,
  resolved: ResolvedVersion | null,
  mods: ScannedMod[],
  issues: DiagnosticIssue[]
): Promise<void> {
  const required =
    instance.javaMajor ?? resolved?.json.javaVersion?.majorVersion ?? null
  if (!required) return
  const modJava = highestModJavaRequirement(mods)

  let javas: JavaInfo[] = []
  try {
    javas = await detectJava(baseDir, instance.javaPath ?? settings.javaPath)
  } catch {
    javas = []
  }

  if (instance.javaPath) {
    try {
      await fs.access(instance.javaPath, fsConstants.X_OK)
    } catch {
      issues.push(
        issue(
          'java-path-missing',
          'java',
          'error',
          '指定的 Java 路径不存在',
          `${instance.javaPath} 无法访问。实例会按自动检测结果或启动前弹窗重新选择 Java。`
        )
      )
      return
    }
  }

  if (modJava && modJava.major > required) {
    const selected = instance.javaPath
      ? javas.find((java) => java.path === instance.javaPath)
      : null
    if (!selected || selected.major < modJava.major) {
      const available = [
        ...new Set(javas.filter((java) => java.major >= modJava.major).map((java) => java.major))
      ].sort((left, right) => left - right)
      const guidance =
        available.length > 0
          ? `本机已检测到 Java ${available.join(' / ')}，请在实例启动设置里指定它。`
          : `本机没有检测到 Java ${modJava.major}，请先在设置里检测或下载对应运行时，再在实例启动设置里指定。`
      const selectedText = selected
        ? `实例当前指定的是 Java ${selected.major}`
        : instance.javaPath
          ? '实例指定的 Java 无法确认主版本'
          : ''
      issues.push(
        issue(
          'java-mod-requirement',
          'java',
          'error',
          `模组要求 Java ${modJava.major}`,
          `${modJava.mod.name || modJava.mod.file} 声明需要 Java ${modJava.major} 及以上，但 Minecraft ${instance.gameVersion} 默认使用 Java ${required}${selectedText ? `，${selectedText}` : ''}。${guidance}否则 Fabric/Forge 会在加载阶段以“模组不兼容”退出。`,
          [],
          [modJava.mod.file]
        )
      )
    }
  }

  const strict =
    instance.loader === 'forge' || instance.loader === 'neoforge'
  const matching = javas.filter((java) =>
    strict ? java.major === required : java.major >= required
  )
  if (matching.length > 0) {
    const preferred = instance.javaPath
      ? javas.find((java) => java.path === instance.javaPath)
      : null
    if (instance.javaPath && preferred && !matching.some((java) => java.path === preferred.path)) {
      issues.push(
        issue(
          'java-preferred-mismatch',
          'java',
          'warning',
          '实例指定的 Java 与版本不匹配',
          `实例指定 Java ${preferred.major}，但 Minecraft ${instance.gameVersion} 需要 Java ${required}。启动时会自动改用兼容运行时。`
        )
      )
    }
    return
  }

  if (settings.autoJava) {
    issues.push(
      issue(
        'java-missing-auto',
        'java',
        'warning',
        `未找到 Java ${required}`,
        `启动时会从 ${settings.source === 'mirror' ? 'BMCLAPI' : 'Mojang'} 自动准备对应运行时；如果准备失败，游戏会无法启动。`
      )
    )
  } else {
    issues.push(
      issue(
        'java-missing',
        'java',
        'error',
        `缺少 Java ${required}`,
        '自动准备 Java 已关闭，请在设置或实例启动设置里指定一个兼容的 java.exe。'
      )
    )
  }
}

function checkMemory(
  instance: InstanceSummary,
  settings: ReturnType<typeof getSettings>,
  modCount: number,
  issues: DiagnosticIssue[],
  allocated = instance.memoryAuto !== false
    ? computeAutoMemoryMb({
        modCount,
        loader: instance.loader,
        availableMb: availablePhysicalMemoryMb(),
        totalMb: Math.floor(os.totalmem() / 1024 / 1024)
      })
    : instance.memoryMb ?? settings.maxMemoryMb
): void {
  const auto = instance.memoryAuto !== false
  const totalMb = Math.round(os.totalmem() / 1024 / 1024)
  const recommendedMin = modCount > 120 ? 6144 : modCount > 40 ? 4096 : 2048

  if (allocated > totalMb * 0.8) {
    issues.push(
      issue(
        'memory-too-high',
        'memory',
        'error',
        '内存分配超过系统可用范围',
        `${auto ? '启动时自动计算' : '实例分配'} ${allocated} MB，系统总计约 ${totalMb} MB。给系统留出至少 20% 内存，否则启动器、驱动和游戏都可能被系统终止。`,
        [],
        []
      )
    )
    return
  }
  if (!auto && allocated > totalMb * 0.6) {
    issues.push(
      issue(
        'memory-high',
        'memory',
        'warning',
        '内存分配偏高',
        `实例分配 ${allocated} MB，系统总计约 ${totalMb} MB。大型整合包之外建议控制在 ${Math.floor(totalMb * 0.6)} MB 以内。`
      )
    )
  }
  if (allocated < 1024) {
    issues.push(
      issue(
        'memory-too-low',
        'memory',
        'error',
        '内存分配过低',
        `${auto ? '启动时自动计算' : '实例只分配了'} ${allocated} MB，Minecraft 可能无法启动。建议至少 2048 MB。`
      )
    )
  } else if (allocated < recommendedMin && modCount > 0) {
    issues.push(
      issue(
        'memory-low',
        'memory',
        'warning',
        '内存分配可能偏低',
        `当前实例有 ${modCount} 个启用模组，${auto ? '启动时自动计算' : '分配'} ${allocated} MB；这个规模建议至少 ${recommendedMin} MB。`
      )
    )
  }
}

async function checkGameFiles(
  instance: InstanceSummary,
  gameDir: string,
  baseDir: string,
  resolved: ResolvedVersion | null,
  issues: DiagnosticIssue[]
): Promise<void> {
  try {
    await fs.access(gameDir, fsConstants.W_OK)
  } catch {
    issues.push(
      issue(
        'game-dir-readonly',
        'files',
        'warning',
        '游戏目录不可写',
        `${gameDir} 当前不可写。游戏无法保存设置、存档或日志，请检查目录权限。`
      )
    )
  }

  if (!resolved) return

  const versionDir = join(baseDir, 'versions', resolved.jarId)
  const clientJar = join(versionDir, `${resolved.jarId}.jar`)
  if (!(await exists(clientJar))) {
    issues.push(
      issue(
        'files-client-jar',
        'files',
        'error',
        '客户端 jar 缺失',
        '游戏核心文件不完整。请在实例管理里执行「补全文件」后再启动。'
      )
    )
  }

  const librariesDir = join(baseDir, 'libraries')
  if (!(await exists(librariesDir))) {
    issues.push(
      issue(
        'files-libraries',
        'files',
        'warning',
        '运行库目录缺失',
        '没有找到 libraries 目录，启动时可能无法加载 Forge/NeoForge/Fabric 依赖。'
      )
    )
  }

  const assetIndex = resolved.json.assetIndex?.id ?? resolved.json.assets
  if (assetIndex) {
    const indexPath = join(baseDir, 'assets', 'indexes', `${assetIndex}.json`)
    if (!(await exists(indexPath))) {
      issues.push(
        issue(
          'files-assets',
          'files',
          'warning',
          '资源索引缺失',
          `没有找到 assets/indexes/${assetIndex}.json，游戏可能缺少贴图或声音；可以在下载页补全文件。`
        )
      )
    }
  }

  const modsDir = join(gameDir, 'mods')
  if (!(await exists(modsDir)) && instance.modCount > 0) {
    issues.push(
      issue(
        'files-mods-missing',
        'files',
        'error',
        '模组目录缺失',
        '实例记录里有模组，但 mods 目录不存在。实例可能被移动或未完整安装。'
      )
    )
  }
}

function checkModConflicts(mods: ScannedMod[], issues: DiagnosticIssue[]): void {
  const enabledIds = new Map(
    mods
      .filter((mod) => mod.enabled && mod.environment !== 'server' && mod.id)
      .map((mod) => [mod.id, mod.file])
  )
  const optifine = enabledIds.get('optifine') ?? enabledIds.get('optifabric')
  const sodium = enabledIds.get('sodium') ?? enabledIds.get('rubidium') ?? enabledIds.get('embeddium')
  if (optifine && sodium) {
    issues.push(
      issue(
        'mod-optifine-conflict',
        'mods',
        'error',
        'OptiFine 与 Sodium/Embeddium 冲突',
        '两者都会接管渲染管线，放在同一个实例通常会崩溃或黑屏。请保留其中一个。',
        [optifine, sodium],
        [optifine, sodium]
      )
    )
  }
}

async function analyzeLatestCrash(
  gameDir: string,
  mods: ScannedMod[]
): Promise<CrashReportView | null> {
  const crash = await readLatestCrash(gameDir)
  if (!crash) return null
  const issues = analyzeCrashText(crash.text, mods)
  const excerpt = collectExcerpt(crash.text, issues)
  if (!issues.length) {
    issues.push({
      ...issue(
        'crash-generic',
        'crash',
        'error',
        '游戏上次异常退出',
        '没有匹配到常见错误规则。下面是日志尾部，建议打开日志目录查看完整堆栈。',
        excerpt.slice(-8)
      ),
      confidence: 'low',
      steps: [
        '复制诊断信息，先查看崩溃报告里的第一条 Exception/Caused by。',
        '禁用崩溃前最近新增或更新的模组，验证是否恢复。',
        '确认问题后，把崩溃报告发给整合包作者或社区求助。'
      ]
    })
  }
  const summary =
    findCrashSummary(crash.text) || issues[0]?.title || '游戏异常退出'
  return {
    found: true,
    file: crash.file,
    createdAt: crash.createdAt,
    summary,
    excerpt,
    issues
  }
}

async function readLatestCrash(gameDir: string): Promise<CrashRead | null> {
  const crashDir = join(gameDir, 'crash-reports')
  try {
    const entries = await fs.readdir(crashDir, { withFileTypes: true })
    const candidates: { path: string; name: string; mtime: number }[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.txt')) continue
      const path = join(crashDir, entry.name)
      try {
        const stat = await fs.stat(path)
        candidates.push({ path, name: entry.name, mtime: stat.mtimeMs })
      } catch {
        /* ignore */
      }
    }
    candidates.sort((left, right) => right.mtime - left.mtime)
    if (candidates[0]) {
      return {
        file: `crash-reports/${candidates[0].name}`,
        createdAt: candidates[0].mtime,
        text: await readTail(candidates[0].path)
      }
    }
  } catch {
    /* no crash folder */
  }

  const latestLog = join(gameDir, 'logs', 'latest.log')
  try {
    const stat = await fs.stat(latestLog)
    if (Date.now() - stat.mtimeMs > 12 * 60 * 60 * 1000) return null
    const text = await readTail(latestLog)
    if (
      !/Exception in thread|FATAL|A fatal error|crash report|Minecraft Crash|Incompatible mods found|Some of your mods are incompatible|需要.*?java.*?\d+.*?及以上|requires (?:Java|JDK)\s*\d+/i.test(
        text
      )
    ) {
      return null
    }
    return { file: 'logs/latest.log', createdAt: stat.mtimeMs, text }
  } catch {
    return null
  }
}

async function readTail(path: string, length = 220_000): Promise<string> {
  const stat = await fs.stat(path)
  const size = Math.min(stat.size, length)
  if (size <= 0) return ''
  const handle = await fs.open(path, 'r')
  try {
    const buffer = Buffer.alloc(size)
    await handle.read(buffer, 0, size, stat.size - size)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

const CRASH_RULES: {
  id: string
  pattern: RegExp
  category: DiagnosticIssue['category']
  severity: DiagnosticIssue['severity']
  title: string
  detail: string
}[] = [
  {
    id: 'crash-oom',
    pattern: /OutOfMemoryError|Java heap space|GC overhead limit exceeded/i,
    category: 'memory',
    severity: 'error',
    title: '游戏内存不足',
    detail: 'Java 堆已经耗尽。可以在实例启动设置里提高内存，或减少模组/光影。'
  },
  {
    id: 'crash-java',
    pattern: /UnsupportedClassVersionError|class file (?:major )?version|Java \d+ .*required/i,
    category: 'java',
    severity: 'error',
    title: 'Java 版本不匹配',
    detail: '当前 Java 与游戏或加载器要求不一致。在实例启动设置里换成对应主版本的 Java。'
  },
  {
    id: 'crash-java-mod',
    pattern: /需要.*?java.*?\d+.*?及以上|requires (?:Java|JDK)\s*\d+|requires.*?Java.*?version/i,
    category: 'java',
    severity: 'error',
    title: '模组要求更高的 Java 版本',
    detail: '日志显示有模组要求比本次启动更高的 Java。打开实例的「启动设置」，把 Java 换到日志中要求的主版本（例如 Java 21）再启动；本机没有时先在设置里检测或下载对应 Java。'
  },
  {
    id: 'crash-classpath',
    pattern: /ClassNotFoundException|NoClassDefFoundError/i,
    category: 'mods',
    severity: 'error',
    title: '缺少类或前置库',
    detail: '堆栈里有类加载失败，通常是前置缺失、模组版本不匹配或 Java 版本不对。先看堆栈里出现的模组名和包名，优先重新下载该模组及其前置。'
  },
  {
    id: 'crash-ticking',
    pattern: /Exception ticking|Ticking (?:entity|block entity)|Exception in server tick loop|Ticking screen/i,
    category: 'crash',
    severity: 'error',
    title: '游戏运行中崩溃（tick）',
    detail: '某个实体、方块或模组在游戏刻更新时抛错。优先检查崩溃前新增的模组、近期更新的模组，以及崩溃报告里点名的方块/实体。'
  },
  {
    id: 'crash-render',
    pattern: /Exception rendering|Rendering (?:overlay|screen)|Render thread|Failed to render/i,
    category: 'graphics',
    severity: 'warning',
    title: '渲染阶段崩溃',
    detail: '问题出在画面渲染阶段，常见于光影、着色器、Sodium/Embeddium 或渲染类模组。先移除光影，再排查最近更新的渲染模组。'
  },
  {
    id: 'crash-world',
    pattern: /Failed to load (?:world|level)|World.*(?:corrupt|corruption)|Chunk.*(?:corrupt|corruption)/i,
    category: 'files',
    severity: 'error',
    title: '存档或区块损坏',
    detail: '游戏无法正常读取世界数据。先从备份恢复最近存档，再检查崩溃前是否安装过世界生成类模组。'
  },
  {
    id: 'crash-dependency',
    pattern: /Missing or unsupported mandatory dependencies|which is missing|Missing required|requires .+? which is missing|Mod ID: '?([^'\n]+)'?/i,
    category: 'mods',
    severity: 'error',
    title: '缺少前置模组',
    detail: '日志指出有模组的前置未满足。请打开模组列表，补装日志里提到的前置。'
  },
  {
    id: 'crash-duplicate',
    pattern: /Duplicate mods|duplicate mod id|two mods with the same id|duplicate mods/i,
    category: 'mods',
    severity: 'error',
    title: '模组 ID 重复',
    detail: '同一个模组被放了多个版本，加载器无法决定加载哪一个。禁用其中一个。'
  },
  {
    id: 'crash-mixin',
    pattern: /Mixin apply failed|MixinTransformerError|Critical injection failure|mixin.*(failed|error)/i,
    category: 'mods',
    severity: 'error',
    title: 'Mixin 注入失败',
    detail: '通常是两个模组修改了同一个类，或模组版本与 Minecraft 不匹配。把堆栈里出现的模组作为排查起点。'
  },
  {
    id: 'crash-corrupt',
    pattern: /Invalid mod file|not a valid mod file|ZipException|invalid LOC header|Error reading zip/i,
    category: 'mods',
    severity: 'error',
    title: '模组文件损坏',
    detail: '有一个模组 jar 无法读取。重新下载日志里出现的文件，或先禁用它。'
  },
  {
    id: 'crash-graphics',
    pattern: /Pixel format not accelerated|Failed to create GL context|GLFW error|OpenGL.*(?:error|not supported)|libGL error/i,
    category: 'graphics',
    severity: 'warning',
    title: '图形环境初始化失败',
    detail: '可能是显卡驱动、远程桌面或 OpenGL 不可用。更新显卡驱动，或移除光影/渲染类模组后再试。'
  },
  {
    id: 'crash-module',
    pattern: /module .* does not export|InaccessibleObjectException|IllegalAccessError/i,
    category: 'java',
    severity: 'error',
    title: 'Java 模块访问失败',
    detail: '加载器与 Java 版本组合不兼容。优先尝试该 Minecraft 版本对应的官方 Java 主版本。'
  },
  {
    id: 'crash-binary',
    pattern: /NoSuchMethodError|NoSuchFieldError|IncompatibleClassChangeError/i,
    category: 'mods',
    severity: 'error',
    title: '模组与游戏版本不兼容',
    detail: '模组调用了不存在的类/方法。检查堆栈里出现的模组是否适用于当前 Minecraft 版本。'
  },
  {
    id: 'crash-main',
    pattern: /Could not find or load main class|Unable to access jarfile/i,
    category: 'files',
    severity: 'error',
    title: '游戏主文件缺失',
    detail: '客户端 jar 或类路径不完整。请在实例管理里补全文件。'
  }
]

const CRASH_STEP_GUIDE: Record<
  string,
  { confidence: 'high' | 'medium' | 'low'; steps: string[] }
> = {
  'crash-oom': {
    confidence: 'high',
    steps: [
      '打开实例「启动设置」，把内存提高 1024–2048 MB 后重试。',
      '先关闭光影/高分辨率材质，降低渲染距离。',
      '如果仍然崩溃，检查是否有模组在泄露内存；用最近新增模组逐个排除。'
    ]
  },
  'crash-java': {
    confidence: 'high',
    steps: [
      '打开实例「启动设置」，换成本次游戏版本要求的 Java 主版本。',
      '本机没有对应 Java 时，先到设置里检测或下载。',
      '改完先不要加额外 JVM 参数，直接重新启动验证。'
    ]
  },
  'crash-java-mod': {
    confidence: 'high',
    steps: [
      '按崩溃日志里写的 Java 版本，在「启动设置」中指定对应运行时。',
      '确认没有同时混用 Java 8/17/21 的启动参数。',
      '重新启动后再看是否还提示模组要求 Java。'
    ]
  },
  'crash-classpath': {
    confidence: 'medium',
    steps: [
      '检查崩溃堆栈里出现的模组及其前置是否都已安装。',
      '重新下载堆栈涉及的模组，排除下载不完整。',
      '确认模组适用于当前 Minecraft 与加载器版本。'
    ]
  },
  'crash-ticking': {
    confidence: 'medium',
    steps: [
      '先禁用崩溃前最近新增或更新的模组，验证是否恢复。',
      '按崩溃报告里的方块/实体名称查找对应模组。',
      '确认问题模组后，更新到修复版本或暂时移除。'
    ]
  },
  'crash-render': {
    confidence: 'medium',
    steps: [
      '先移除光影和着色器包，再启动。',
      '更新显卡驱动；如果是远程桌面/虚拟机，先在本机测试。',
      '临时移除 Sodium、Embeddium 或最近更新的渲染模组。'
    ]
  },
  'crash-world': {
    confidence: 'high',
    steps: [
      '先从实例的「存档备份」恢复最近一次可用存档，不要继续写入当前世界。',
      '检查崩溃前是否新增了世界生成/结构类模组。',
      '恢复后先备份，再逐个启用可疑模组。'
    ]
  },
  'crash-dependency': {
    confidence: 'high',
    steps: [
      '在内容管理里补装日志点名的前置模组。',
      '确认前置版本满足模组声明的版本范围。',
      '装好后重新启动；仍报错时再看新的缺失 ID。'
    ]
  },
  'crash-duplicate': {
    confidence: 'high',
    steps: [
      '在实例「内容」里找到同名的多个版本。',
      '只保留一个与当前 Minecraft/加载器匹配的版本。',
      '不要只改扩展名，直接从内容管理里禁用或删除多余版本。'
    ]
  },
  'crash-mixin': {
    confidence: 'medium',
    steps: [
      '按堆栈里出现的模组，优先禁用最近更新的那个。',
      '检查两个模组是否修改了同一个类；保留其中一个。',
      '确认模组版本与 Minecraft 版本匹配。'
    ]
  },
  'crash-corrupt': {
    confidence: 'high',
    steps: [
      '重新下载崩溃报告里点名的 jar 文件。',
      '如果不确定是哪个文件，先禁用最近新增的模组。',
      '检查磁盘空间和下载缓存，避免文件再次损坏。'
    ]
  },
  'crash-graphics': {
    confidence: 'medium',
    steps: [
      '更新显卡驱动，并确认不是远程桌面/虚拟机环境。',
      '移除光影和渲染优化模组后再试。',
      '笔记本双显卡时，强制使用独立显卡启动 Java。'
    ]
  },
  'crash-module': {
    confidence: 'medium',
    steps: [
      '换用该 Minecraft 版本对应的官方 Java 主版本。',
      '检查启动参数里是否有不兼容的 --add-opens/--add-exports。',
      '恢复默认 JVM 参数后再启动。'
    ]
  },
  'crash-binary': {
    confidence: 'medium',
    steps: [
      '确认堆栈里的模组适用于当前 Minecraft 与加载器版本。',
      '更新该模组及其前置到最新兼容版本。',
      '如果刚更新过前置，尝试回退到上一个版本。'
    ]
  },
  'crash-main': {
    confidence: 'high',
    steps: [
      '在实例管理里执行「补全文件」。',
      '仍然失败时重新安装该版本/整合包。',
      '检查 Java 路径是否指向有效的 java.exe。'
    ]
  }
}

function analyzeCrashText(text: string, mods: ScannedMod[]): DiagnosticIssue[] {
  const lines = text.split(/\r?\n/)
  const issues: DiagnosticIssue[] = []
  const seen = new Set<string>()
  for (const rule of CRASH_RULES) {
    let matchIndex = -1
    for (let index = 0; index < lines.length; index += 1) {
      if (rule.pattern.test(lines[index])) {
        matchIndex = index
        break
      }
    }
    if (matchIndex < 0 || seen.has(rule.id)) continue
    seen.add(rule.id)
    const evidence = lines
      .slice(Math.max(0, matchIndex - 2), matchIndex + 4)
      .map((line, offset) => `${Math.max(1, matchIndex - 2 + offset + 1)}: ${line}`)
      .slice(0, 8)
    const jarNames =
      rule.category === 'mods'
        ? findJarNames(
            lines.slice(Math.max(0, matchIndex - 3), matchIndex + 8).join('\n'),
            mods
          )
        : []
    const guide = CRASH_STEP_GUIDE[rule.id]
    issues.push({
      ...issue(rule.id, rule.category, rule.severity, rule.title, rule.detail, evidence, jarNames),
      confidence: guide?.confidence ?? 'medium',
      steps: guide?.steps ?? []
    })
  }
  return issues
}

function findJarNames(text: string, mods: ScannedMod[]): string[] {
  const fileSet = new Set(mods.map((mod) => mod.file.toLowerCase()))
  const byId = new Map(mods.map((mod) => [mod.id.toLowerCase(), mod]))
  const result: string[] = []
  const push = (file: string | undefined): void => {
    if (!file || result.length >= 4) return
    if (!result.some((item) => item.toLowerCase() === file.toLowerCase())) result.push(file)
  }
  for (const match of text.match(/[A-Za-z0-9_.+\-]+\.jar/gi) ?? []) {
    const name = basename(match)
    if (fileSet.has(name.toLowerCase())) push(name)
  }
  // 崩溃报告常写 Mod ID / Suspected mod，而不是 jar 文件名。
  for (const match of text.matchAll(
    /(?:Mod\s*ID|modId|Suspected mods?)\s*[:=]\s*["']?([a-z][a-z0-9_.-]{2,})/gi
  )) {
    push(byId.get(match[1].toLowerCase())?.file)
  }
  for (const match of text.matchAll(/^--\s*Mod\s+([A-Za-z0-9_]+)\s*--$/gim)) {
    push(byId.get(match[1].toLowerCase())?.file)
  }
  return result
}

function collectExcerpt(text: string, issues: DiagnosticIssue[]): string[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  const evidence = new Set<string>()
  for (const issue of issues) {
    for (const line of issue.evidence) evidence.add(line)
  }
  if (evidence.size > 0) return [...evidence].slice(0, 40)
  return lines.slice(-24).map((line) => line.slice(0, 500))
}

function findCrashSummary(text: string): string | null {
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    if (/(Exception|Error|Caused by):/.test(line) && line.trim().length > 8) {
      return line.trim().slice(0, 240)
    }
  }
  return null
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.access(path)
    return true
  } catch {
    return false
  }
}
