import { app, safeStorage } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import os from 'node:os'
import { BUNDLED_CURSEFORGE_API_KEY, DEFAULT_UPDATE_FEED } from './buildSecrets'
import type {
  AccountView,
  AccountsPayload,
  AccentName,
  DownloadSource,
  LauncherSettings,
  StoredAccount,
  ThemeMode
} from '../../shared/types'

interface VersionStat {
  lastPlayed: number
}

interface ConfigData {
  settings: LauncherSettings
  accounts: StoredAccount[]
  activeAccountId: string | null
  versionStats: Record<string, VersionStat>
}

const THEMES: ThemeMode[] = ['light', 'dark', 'system']
const ACCENTS: AccentName[] = ['cyan', 'blue', 'green', 'orange', 'pink', 'violet', 'red', 'slate']
const SOURCES: DownloadSource[] = ['official', 'mirror']

let data: ConfigData | null = null
let configPath = ''
let saveQueue: Promise<void> = Promise.resolve()

const SEALED_TOKEN_PREFIX = 'enc:v1:'

/**
 * 账户令牌只在磁盘上加密，内存里的 StoredAccount 仍然保持明文，
 * 这样 auth.ts 不需要改调用方式；旧 config 的明文会在下次 persist 时自动迁移。
 */
function sealToken(value: string): string {
  if (!value) return ''
  try {
    if (typeof safeStorage?.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) return value
    return `${SEALED_TOKEN_PREFIX}${safeStorage.encryptString(value).toString('base64')}`
  } catch {
    return value
  }
}

function openToken(value: string): string {
  if (!value) return ''
  if (!value.startsWith(SEALED_TOKEN_PREFIX)) return value
  try {
    if (typeof safeStorage?.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.decryptString(
      Buffer.from(value.slice(SEALED_TOKEN_PREFIX.length), 'base64')
    )
  } catch {
    return ''
  }
}

export function getConfigDir(): string {
  const override = process.env.WINDLETTER_CONFIG_DIR?.trim()
  if (override) return override
  return app.getPath('userData')
}

export function getLogDir(): string {
  return join(getConfigDir(), 'logs')
}

export function getRuntimeDir(): string {
  return join(getConfigDir(), 'runtime')
}

export function getCacheDir(): string {
  return join(getConfigDir(), 'cache')
}

export function getDefaultGameDir(): string {
  const override = process.env.WINDLETTER_GAME_DIR?.trim()
  if (override) return override
  const packaged = typeof app?.isPackaged === 'boolean' ? app.isPackaged : true
  // 只读 app.isPackaged 是安全的；但 app.getPath 要求 ready 之后才可用（单元测试里没有 Electron），
  // 所以取不到就退回 userData 同级目录，绝不让默认设置因为环境问题抛错。
  if (!packaged) {
    try {
      return join(app.getPath('appData'), '.minecraft')
    } catch {
      return join(dirname(getConfigDir()), '.minecraft')
    }
  }
  return join(getConfigDir(), 'minecraft')
}

export function defaultSettings(): LauncherSettings {
  const halfRam = Math.floor(os.totalmem() / 1024 / 1024 / 2)
  const memory = Math.min(8192, Math.max(2048, Math.round(halfRam / 512) * 512))
  return {
    theme: 'system',
    accent: 'cyan',
    uiPreset: 'classic',
    homeLayout: 'simple',
    backgroundImages: [],
    backgroundIntervalSec: 30,
    backgroundDim: 35,
    backgroundBlur: 0,
    source: 'mirror',
    modrinthMirror: true,
    localPackFolders: [],
    cacheLimitMb: 2048,
    gameDir: getDefaultGameDir(),
    versionFolders: [],
    javaPath: null,
    autoJava: true,
    maxMemoryMb: memory,
    optimizeMemoryBeforeLaunch: false,
    extraJvmArgs: '',
    downloadProxy: '',
    downloadConcurrency: 32,
    lastVersionId: null,
    lastInstanceId: null,
    externalLauncherPath: null,
    msClientId: 'aa15c755-3620-4340-9218-38823f890f1a',
    curseForgeApiKey: BUNDLED_CURSEFORGE_API_KEY,
    curseForgeApiBase: 'https://api.curseforge.com',
    curseForgeCompatDownloads: false,
    curseForgeUseMirror: false,
    autoModDependencies: true,
    autoWorldBackup: true,
    worldBackupLimit: 10,
    kubeJsBackupLimit: 50,
    contentBackupLimit: 6,
    backupMaxAgeDays: 0,
    memorySaver: true,
    hideAfterLaunch: false,
    customResolution: false,
    windowWidth: 1280,
    windowHeight: 720,
    autoCheckUpdates: true,
    updateFeed: DEFAULT_UPDATE_FEED,
    closeToTray: false,
    launchAtLogin: false,
    windowMode: 'windowed',
    gameLanguage: '',
    uiScale: 100,
    motion: 'system',
    downloadRetries: 3,
    openFolderAfterDownload: false,
    crashAutoAssist: true,
    afterDownloadAction: 'none',
    downloadSpeedLimitKbps: 0
  }
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

function sanitizeVersionFolders(list: unknown[], fallback: string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const folder of list) {
    if (
      typeof folder !== 'string' ||
      !folder.trim() ||
      folder.length > 1024 ||
      !isAbsolute(folder.trim())
    ) {
      continue
    }
    const path = resolve(folder.trim())
    const key = path.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(path)
    if (result.length >= 20) break
  }
  return result
}

function sanitizeSettings(input: Partial<LauncherSettings>, base: LauncherSettings): LauncherSettings {
  // 调用方（含手改过的 config.json）不一定给对象，字段类型也不可信，
  // 所以下面每个数组在用之前先确认真是数组，坏数据一律回落到 base。
  const patch: Partial<LauncherSettings> =
    input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const merged = { ...base, ...patch }
  return {
    theme: THEMES.includes(merged.theme) ? merged.theme : base.theme,
    accent: ACCENTS.includes(merged.accent) ? merged.accent : base.accent,
    uiPreset: merged.uiPreset === 'lunar' ? 'lunar' : 'classic',
    homeLayout: merged.homeLayout === 'classic' ? 'classic' : 'simple',
    backgroundImages: (() => {
      const legacy = (patch as Partial<LauncherSettings> & { backgroundImage?: unknown }).backgroundImage
      const raw = Array.isArray(patch.backgroundImages)
        ? patch.backgroundImages
        : typeof legacy === 'string'
          ? [legacy]
          : Array.isArray(base.backgroundImages)
            ? base.backgroundImages
            : []
      const names: string[] = []
      for (const value of raw) {
        if (
          typeof value === 'string' &&
          /^custom-[a-z0-9-]+\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(value) &&
          !names.includes(value)
        ) {
          names.push(value)
        }
        if (names.length >= 20) break
      }
      return names
    })(),
    backgroundIntervalSec: clamp(merged.backgroundIntervalSec, 5, 300, base.backgroundIntervalSec),
    backgroundDim: clamp(merged.backgroundDim, 0, 80, base.backgroundDim),
    backgroundBlur: clamp(merged.backgroundBlur, 0, 24, base.backgroundBlur),
    source: SOURCES.includes(merged.source) ? merged.source : base.source,
    modrinthMirror: Boolean(merged.modrinthMirror),
    localPackFolders: Array.isArray(merged.localPackFolders)
      ? [
          ...new Set(
            merged.localPackFolders
              .filter(
                (folder): folder is string =>
                  typeof folder === 'string' &&
                  folder.trim().length > 0 &&
                  folder.length <= 1024 &&
                  isAbsolute(folder.trim())
              )
              .map((folder) => resolve(folder.trim()))
          )
        ].slice(0, 20)
      : Array.isArray(base.localPackFolders)
        ? base.localPackFolders
        : [],
    cacheLimitMb: clamp(merged.cacheLimitMb, 0, 65536, base.cacheLimitMb),
    gameDir: typeof merged.gameDir === 'string' && merged.gameDir.trim() ? merged.gameDir.trim() : base.gameDir,
    versionFolders: Array.isArray(merged.versionFolders)
      ? sanitizeVersionFolders(merged.versionFolders, base.versionFolders)
      : Array.isArray(base.versionFolders)
        ? base.versionFolders
        : [],
    javaPath: typeof merged.javaPath === 'string' && merged.javaPath.trim() ? merged.javaPath.trim() : null,
    autoJava: Boolean(merged.autoJava),
    maxMemoryMb: clamp(merged.maxMemoryMb, 512, 32768, base.maxMemoryMb),
    optimizeMemoryBeforeLaunch: merged.optimizeMemoryBeforeLaunch === true,
    extraJvmArgs: typeof merged.extraJvmArgs === 'string' ? merged.extraJvmArgs.slice(0, 4000) : '',
    downloadProxy:
      typeof merged.downloadProxy === 'string'
        ? merged.downloadProxy.trim().slice(0, 300)
        : '',
    downloadConcurrency: clamp(merged.downloadConcurrency, 4, 128, base.downloadConcurrency),
    lastVersionId: typeof merged.lastVersionId === 'string' && merged.lastVersionId ? merged.lastVersionId : null,
    lastInstanceId:
      typeof merged.lastInstanceId === 'string' && merged.lastInstanceId ? merged.lastInstanceId : null,
    externalLauncherPath:
      typeof merged.externalLauncherPath === 'string' && merged.externalLauncherPath.trim()
        ? merged.externalLauncherPath.trim()
        : null,
    msClientId:
      typeof merged.msClientId === 'string' && merged.msClientId.trim()
        ? merged.msClientId.trim()
        : 'aa15c755-3620-4340-9218-38823f890f1a',
    curseForgeApiKey:
      typeof merged.curseForgeApiKey === 'string' && merged.curseForgeApiKey.trim()
        ? merged.curseForgeApiKey.trim().slice(0, 512)
        : BUNDLED_CURSEFORGE_API_KEY,
    curseForgeCompatDownloads: Boolean(merged.curseForgeCompatDownloads),
    curseForgeUseMirror: Boolean(merged.curseForgeUseMirror),
    autoModDependencies: merged.autoModDependencies !== false,
    autoWorldBackup: merged.autoWorldBackup !== false,
    worldBackupLimit: clamp(merged.worldBackupLimit, 1, 30, 10),
    kubeJsBackupLimit: clamp(merged.kubeJsBackupLimit, 1, 500, 50),
    contentBackupLimit: clamp(merged.contentBackupLimit, 1, 30, 6),
    backupMaxAgeDays: clamp(merged.backupMaxAgeDays, 0, 3650, 0),
    memorySaver: merged.memorySaver !== false,
    curseForgeApiBase: (() => {
      const raw =
        typeof merged.curseForgeApiBase === 'string' && merged.curseForgeApiBase.trim()
          ? merged.curseForgeApiBase.trim().replace(/\/+$/, '')
          : 'https://api.curseforge.com'
      try {
        const url = new URL(raw)
        return url.protocol === 'https:' ? url.toString().replace(/\/+$/, '') : 'https://api.curseforge.com'
      } catch {
        return 'https://api.curseforge.com'
      }
    })(),
    hideAfterLaunch: Boolean(merged.hideAfterLaunch),
    customResolution: Boolean(merged.customResolution),
    windowWidth: clamp(merged.windowWidth, 320, 7680, base.windowWidth),
    windowHeight: clamp(merged.windowHeight, 240, 4320, base.windowHeight),
    autoCheckUpdates: merged.autoCheckUpdates !== false,
    updateFeed:
      typeof merged.updateFeed === 'string' ? merged.updateFeed.trim().slice(0, 500) : '',
    closeToTray: Boolean(merged.closeToTray),
    launchAtLogin: Boolean(merged.launchAtLogin),
    windowMode: merged.windowMode === 'fullscreen' ? 'fullscreen' : 'windowed',
    gameLanguage:
      merged.gameLanguage === 'zh_cn' || merged.gameLanguage === 'en_us'
        ? merged.gameLanguage
        : '',
    uiScale: [90, 100, 110, 125].includes(merged.uiScale) ? merged.uiScale : base.uiScale,
    motion:
      merged.motion === 'full' || merged.motion === 'reduced' ? merged.motion : 'system',
    downloadRetries: clamp(merged.downloadRetries, 0, 10, base.downloadRetries),
    openFolderAfterDownload: Boolean(merged.openFolderAfterDownload),
    crashAutoAssist: merged.crashAutoAssist !== false,
    afterDownloadAction:
      merged.afterDownloadAction === 'sleep' ||
      merged.afterDownloadAction === 'shutdown' ||
      merged.afterDownloadAction === 'quit'
        ? merged.afterDownloadAction
        : 'none',
    downloadSpeedLimitKbps: clamp(merged.downloadSpeedLimitKbps, 0, 102400, 0)
  }
}

/**
 * 把磁盘上读到的（可能来自旧版本、被手改或损坏的）配置整理成可信的 settings 对象。
 * 纯函数：不碰文件系统、不依赖已加载的全局 state，便于直接测试。
 * 任何越界值都会被夹到合法范围，未知字段被丢弃，缺失字段回落到默认值。
 */
export function sanitizeSettingsInput(input: unknown, base: LauncherSettings): LauncherSettings {
  return sanitizeSettings(input as Partial<LauncherSettings>, base)
}

/**
 * 账户令牌在写盘时加密；迁移前的旧明文会原样保留 id/uuid，仅令牌被重新封装。
 * 传入的是内存里已解密的账号，所以必须返回新数组，不能原地改（否则内存里的明文被二次加密）。
 */
export function sealAccountTokens(
  accounts: readonly StoredAccount[],
  seal: (value: string) => string = sealToken
): StoredAccount[] {
  return accounts.map((account) => ({
    ...account,
    accessToken: account.accessToken ? seal(account.accessToken) : '',
    refreshToken: account.refreshToken ? seal(account.refreshToken) : undefined
  }))
}

export async function loadConfig(): Promise<void> {
  configPath = join(getConfigDir(), 'config.json')
  const defaults = defaultSettings()
  let parsed: Partial<ConfigData> = {}
  try {
    const raw = await fs.readFile(configPath, 'utf8')
    parsed = JSON.parse(raw) as Partial<ConfigData>
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      try {
        const broken = `${configPath}.broken-${Date.now()}`
        await fs.rename(configPath, broken)
        console.warn(`[config] 配置文件读取失败，已备份到 ${broken}`)
      } catch {
        /* ignore */
      }
    }
  }

  const accounts = Array.isArray(parsed.accounts)
    ? parsed.accounts
        .filter(
          (a): a is StoredAccount =>
            !!a &&
            typeof a.id === 'string' &&
            typeof a.name === 'string' &&
            typeof a.uuid === 'string' &&
            (a.type === 'offline' || a.type === 'microsoft')
        )
        .map((account) => ({
          ...account,
          accessToken:
            typeof account.accessToken === 'string' ? openToken(account.accessToken) : '',
          refreshToken:
            typeof account.refreshToken === 'string' && account.refreshToken
              ? openToken(account.refreshToken)
              : undefined,
          clientId:
            typeof account.clientId === 'string' && account.clientId
              ? account.clientId
              : undefined,
          expiresAt:
            typeof account.expiresAt === 'number' ? account.expiresAt : undefined
        }))
    : []
  const activeId =
    typeof parsed.activeAccountId === 'string' && accounts.some((a) => a.id === parsed.activeAccountId)
      ? parsed.activeAccountId
      : accounts[0]?.id ?? null

  data = {
    settings: sanitizeSettingsInput(parsed.settings ?? {}, defaults),
    accounts,
    activeAccountId: activeId,
    versionStats:
      parsed.versionStats && typeof parsed.versionStats === 'object' ? (parsed.versionStats as Record<string, VersionStat>) : {}
  }
  await fs.mkdir(getConfigDir(), { recursive: true }).catch(() => undefined)
  await persist()
}

function requireData(): ConfigData {
  if (!data) throw new Error('配置尚未加载')
  return data
}

async function persist(): Promise<void> {
  if (!data) return
  if (process.env.WINDLETTER_NO_CONFIG_WRITE === '1') return
  // 构建注入的共享 key 不落盘成明文；用户自填的 key 仍保留在本地配置。
  const snapshot = {
    ...data,
    accounts: sealAccountTokens(data.accounts),
    settings: {
      ...data.settings,
      curseForgeApiKey:
        data.settings.curseForgeApiKey === BUNDLED_CURSEFORGE_API_KEY
          ? ''
          : data.settings.curseForgeApiKey
    }
  }
  const next = JSON.stringify(snapshot, null, 2)
  // 单次写入失败（磁盘满、权限、杀毒锁）只影响这一次：队列先恢复成已完成状态，
  // 否则 saveQueue 会停在 rejected 上，之后所有 persist() 都被跳过，设置静默丢失。
  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      await fs.mkdir(getConfigDir(), { recursive: true })
      const tmp = `${configPath}.tmp`
      await fs.writeFile(tmp, next, 'utf8')
      await fs.rename(tmp, configPath)
    })
  return saveQueue
}

export function getSettings(): LauncherSettings {
  return { ...requireData().settings }
}

export async function updateSettings(patch: Partial<LauncherSettings>): Promise<LauncherSettings> {
  const current = requireData()
  current.settings = sanitizeSettings(patch, current.settings)
  await persist()
  return getSettings()
}

function toView(account: StoredAccount): AccountView {
  return { id: account.id, type: account.type, name: account.name, uuid: account.uuid }
}

export function accountsPayload(): AccountsPayload {
  const current = requireData()
  return {
    accounts: current.accounts.map(toView),
    activeId: current.activeAccountId
  }
}

export function listStoredAccounts(): StoredAccount[] {
  return requireData().accounts.map((a) => ({ ...a }))
}

export function getActiveAccount(): StoredAccount | null {
  const current = requireData()
  return current.accounts.find((a) => a.id === current.activeAccountId) ?? null
}

export function setActiveAccount(id: string): AccountsPayload {
  const current = requireData()
  if (!current.accounts.some((a) => a.id === id)) throw new Error('账户不存在')
  current.activeAccountId = id
  void persist()
  return accountsPayload()
}

export function saveAccount(account: StoredAccount): AccountsPayload {
  const current = requireData()
  const index = current.accounts.findIndex((a) => a.id === account.id)
  if (index >= 0) current.accounts[index] = account
  else current.accounts.push(account)
  current.activeAccountId = account.id
  void persist()
  return accountsPayload()
}

export function removeAccount(id: string): AccountsPayload {
  const current = requireData()
  current.accounts = current.accounts.filter((a) => a.id !== id)
  if (current.activeAccountId === id) current.activeAccountId = current.accounts[0]?.id ?? null
  void persist()
  return accountsPayload()
}

export function markVersionPlayed(id: string): void {
  const current = requireData()
  current.versionStats[id] = { lastPlayed: Date.now() }
  void persist()
}

export function getVersionStats(): Record<string, VersionStat> {
  return { ...requireData().versionStats }
}

export function getLastPlayed(id: string): number | null {
  return requireData().versionStats[id]?.lastPlayed ?? null
}

export function ensureDirs(): Promise<unknown> {
  return Promise.all([fs.mkdir(getLogDir(), { recursive: true }), fs.mkdir(getCacheDir(), { recursive: true })])
}

export function exists(path: string): boolean {
  return existsSync(path)
}

export function offlineUuid(name: string): string {
  const hash = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest()
  hash[6] = (hash[6] & 0x0f) | 0x30
  hash[8] = (hash[8] & 0x3f) | 0x80
  return hash.toString('hex')
}
