import { app } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, promises as fs, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import AdmZip from 'adm-zip'
import type {
  LauncherUpdateInfo,
  LauncherUpdateProgress,
  LauncherUpdateSource,
  LauncherUpdateState
} from '../../shared/types'
import { getCacheDir, getSettings } from './config'
import { CancellationError, downloadFile, NetworkError, probeSourceSpeed } from './net'

/** 已发出更新退出请求；之后的取消/下载错误不应覆盖安装中的状态。 */
let allowQuitForUpdate = false

let quitHook: (() => void) | null = null

/**
 * 安装更新后要真正退出应用。托盘模式下主进程的 close 处理会拦截退出，
 * 所以由入口注册一个“取消拦截并关窗”的回调，更新器只负责调用它。
 */
export function registerQuitHook(run: () => void): void {
  quitHook = run
}

/** 更新安装后立即退出；托盘图标和窗口拦截都由注册的退出回调清理。 */
function quitForUpdate(): void {
  allowQuitForUpdate = true
  try {
    quitHook?.()
  } catch (error) {
    console.warn('[updater] 退出回调失败', error)
  }
  app.quit()
}

const MANIFEST_MAX_BYTES = 512 * 1024
const MANIFEST_TIMEOUT_MS = 20_000
const GITHUB_API_TIMEOUT_MS = 20_000
const GITHUB_API_MAX_BYTES = 1024 * 1024
const RELEASE_CACHE_MAX_BYTES = 64 * 1024
const AUTO_CHECK_CACHE_MS = 6 * 60 * 60_000
const RATE_LIMIT_MAX_BYTES = 4 * 1024
const RATE_LIMIT_MAX_AHEAD_MS = 24 * 60 * 60_000
const INSTALLER_MIN_BYTES = 1024 * 1024
const INSTALLER_MAX_BYTES = 2 * 1024 * 1024 * 1024
const UPDATE_DIR = 'updates'

interface IncrementalPayload {
  urls: string[]
  size: number
  sha256: string
}

interface ReleaseFile {
  info: LauncherUpdateInfo
  version: string
  urls: string[]
  size: number
  sha256: string
  source: LauncherUpdateSource
  /** API 返回或缓存写入的时间，用于显示“上次缓存”。 */
  fetchedAt: number
  rateLimitedUntil: number | null
  /** 增量包（asar 替换）；null 表示该发布只提供完整安装包。 */
  incremental: IncrementalPayload | null
  /** 检查更新时按本机能力选定：true 表示下载/安装增量包。 */
  useIncremental: boolean
}

interface GitHubReleaseSource {
  apiUrl: URL
  fallbackUrl: URL | null
}

interface RateLimitFile {
  schema: 1
  source: string
  until: number
}

class GitHubRateLimitError extends Error {
  constructor(
    message: string,
    readonly until: number
  ) {
    super(message)
    this.name = 'GitHubRateLimitError'
  }
}

interface CachedRelease {
  schema: 1
  source: string
  etag: string
  fetchedAt: number
  release: {
    version: string
    notes: string[]
    publishedAt: number | null
    size: number
    sha256: string
    urls: string[]
    pageUrl: string | null
    incremental?: { urls: string[]; size: number; sha256: string } | null
  }
}

let state: LauncherUpdateState = null as unknown as LauncherUpdateState
let availableRelease: ReleaseFile | null = null
let listener: ((next: LauncherUpdateState) => void) | null = null
let downloadController: AbortController | null = null
let progressTimer: ReturnType<typeof setInterval> | null = null
let checkSequence = 0
let downloading = false
let lastProgressEmit = 0

function createInitialState(): LauncherUpdateState {
  return {
    phase: 'idle',
    currentVersion: launcherVersion(),
    info: null,
    progress: { received: 0, total: 0, speed: 0, percent: null },
    error: null,
    checkedAt: null,
    source: null,
    rateLimitedUntil: null,
    silent: false
  }
}

/** 模块加载早于 Electron app 就绪（单测里甚至没有 Electron），取不到就留空，不抛错。 */
function launcherVersion(): string {
  try {
    return app?.getVersion?.() ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function currentState(): LauncherUpdateState {
  if (!state) state = createInitialState()
  return state
}

function cloneInfo(info: LauncherUpdateInfo | null): LauncherUpdateInfo | null {
  return info ? { ...info, notes: [...info.notes] } : null
}

function snapshot(): LauncherUpdateState {
  const state = currentState()
  return {
    ...state,
    info: cloneInfo(state.info),
    progress: { ...state.progress }
  }
}

function publish(): void {
  listener?.(snapshot())
}

function update(patch: Partial<LauncherUpdateState>, emit = true): void {
  state = { ...currentState(), ...patch }
  if (emit) publish()
}

export function getLauncherUpdateState(): LauncherUpdateState {
  return snapshot()
}

export function setUpdaterListener(
  next: ((payload: LauncherUpdateState) => void) | null
): void {
  listener = next
}

function busy(): boolean {
  const state = currentState()
  return (
    state.phase === 'checking' ||
    state.phase === 'downloading' ||
    state.phase === 'verifying' ||
    state.phase === 'installing' ||
    downloading
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.localhost')
  )
}

/** 只允许 HTTPS；本机测试额外允许 localhost 的 HTTP。 */
function assertRemoteUrl(raw: string, label: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`${label}不是有效的网址`)
  }
  if (url.username || url.password) throw new Error(`${label}不能包含账号或密码`)
  if (url.protocol === 'https:') return url
  if (url.protocol === 'http:' && isLoopback(url.hostname)) return url
  throw new Error(`${label}必须使用 HTTPS（本机测试可使用 localhost）`)
}

/**
 * GitHub Release 页面或 latest.json 地址可自动改用官方 API：
 * 当前网络里 github.com 可能超时，但 api.github.com 与资产域名通常仍可访问。
 */
function githubReleaseSource(feedUrl: URL): GitHubReleaseSource | null {
  const host = feedUrl.hostname.toLowerCase()
  const validName = (value: string): boolean => /^[A-Za-z0-9_.-]{1,100}$/.test(value)
  if (host === 'api.github.com') {
    const match = /^\/repos\/([^/]+)\/([^/]+)\/releases\/latest\/?$/.exec(feedUrl.pathname)
    if (!match || !validName(match[1]) || !validName(match[2])) return null
    const owner = match[1]
    const repo = match[2]
    return {
      apiUrl: new URL(`https://api.github.com/repos/${owner}/${repo}/releases/latest`),
      fallbackUrl: new URL(
        `https://github.com/${owner}/${repo}/releases/latest/download/latest.json`
      )
    }
  }
  if (host !== 'github.com' && host !== 'www.github.com') return null
  const match =
    /^\/([^/]+)\/([^/]+)(?:\/releases(?:\/latest(?:\/download\/[^/]+)?)?)?\/?$/.exec(
      feedUrl.pathname
    )
  if (!match || !validName(match[1]) || !validName(match[2])) return null
  const owner = match[1]
  const repo = match[2]
  return {
    apiUrl: new URL(`https://api.github.com/repos/${owner}/${repo}/releases/latest`),
    fallbackUrl: /\.json$/i.test(feedUrl.pathname)
      ? new URL(feedUrl.toString())
      : new URL(
          `https://github.com/${owner}/${repo}/releases/latest/download/latest.json`
        )
  }
}

function parseVersion(value: string): { numbers: number[]; pre: string[] | null } | null {
  const match = /^v?(\d{1,5})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?(?:-([0-9A-Za-z.-]{1,64}))?$/.exec(
    value.trim()
  )
  if (!match) return null
  return {
    numbers: [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)],
    pre: match[4] ? match[4].split('.') : null
  }
}

export function compareLauncherVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) {
      return a.numbers[index] > b.numbers[index] ? 1 : -1
    }
  }
  if (!a.pre && !b.pre) return 0
  if (!a.pre) return 1
  if (!b.pre) return -1
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    const partA = a.pre[index]
    const partB = b.pre[index]
    if (partA == null) return -1
    if (partB == null) return 1
    const numberA = /^\d+$/.test(partA) ? Number(partA) : null
    const numberB = /^\d+$/.test(partB) ? Number(partB) : null
    if (numberA != null && numberB != null) {
      if (numberA !== numberB) return numberA > numberB ? 1 : -1
    } else if (numberA != null) {
      return -1
    } else if (numberB != null) {
      return 1
    } else if (partA !== partB) {
      return partA > partB ? 1 : -1
    }
  }
  return 0
}

function parseNotes(raw: unknown): string[] {
  const list = typeof raw === 'string' ? raw.split(/\r?\n/) : Array.isArray(raw) ? raw : []
  const notes: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const text = item.trim().replace(/^[-*]\s+/, '').replace(/^#{1,6}\s+/, '')
    if (!text) continue
    notes.push(text.slice(0, 600))
    if (notes.length >= 20) break
  }
  return notes
}

/** Release 里可能同时挂着历史版本的安装包；只认文件名带本次版本号的那一个。 */
export function pickInstallerAsset<T extends Record<string, unknown>>(
  assets: readonly T[],
  version: string
): T | null {
  const exeAssets = assets.filter(
    (asset) => typeof asset.name === 'string' && /\.exe$/i.test(asset.name)
  )
  const versionInName = (asset: T): boolean =>
    typeof asset.name === 'string' && asset.name.includes(version)
  const patterns = [
    /^月月月启动器-.*-setup\.exe$/i,
    /^Yueyueyue-Launcher-.*-setup\.exe$/i,
    /^Windletter-Launcher-.*-setup\.exe$/i,
    /-setup\.exe$/i
  ]
  for (const pattern of patterns) {
    const hit = exeAssets.find((asset) => versionInName(asset) && pattern.test(String(asset.name)))
    if (hit) return hit
  }
  return null
}

/**
 * 把 feed 里填的地址规整成清单地址：
 * GitHub 仓库地址会改走 api.github.com（当前网络里 github.com 常超时），
 * 目录地址自动补 latest.json，并丢掉片段部分。
 */
export function resolveFeedTarget(raw: string): { jsonUrl: URL; apiUrl: URL | null } {
  const value = raw.trim()
  if (!value) throw new Error('尚未配置更新源，请先填写 latest.json 地址或所在目录')
  let url = assertRemoteUrl(value, '更新源地址')
  const github = githubReleaseSource(url)
  if (github) {
    url.hash = ''
    return { jsonUrl: url, apiUrl: github.apiUrl }
  }
  if (!/\.json$/i.test(url.pathname)) {
    if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`
    url = new URL('latest.json', url)
  }
  url.hash = ''
  return { jsonUrl: url, apiUrl: null }
}

/** 清单地址（parseManifest / 下载流程都用它）。 */
function resolveFeedUrl(raw: string): URL {
  return resolveFeedTarget(raw).jsonUrl
}

/**
 * 解析最新发布清单（latest.json）。
 * 只做格式与来源安全校验：HTTPS（本机测试可用 localhost）、合法版本号、大小区间、
 * SHA-256 必填；任何不合法都抛错而不是“猜一个能用的值”。
 */
export function parseUpdateManifest(
  raw: unknown,
  manifestUrl: URL
): {
  version: string
  urls: string[]
  size: number
  sha256: string
  pageUrl: string | null
  publishedAt: number | null
  notes: string[]
  mandatory: boolean
  incremental: IncrementalPayload | null
} {
  if (!isRecord(raw)) throw new Error('更新源返回的清单格式不正确')
  if (raw.schema !== 1) throw new Error('更新清单版本不受支持（需要 schema: 1）')
  if (String(raw.app ?? '').toLowerCase() !== 'windletter') {
    throw new Error('更新清单不属于月月月启动器')
  }
  const version =
    typeof raw.version === 'string' ? raw.version.trim().slice(0, 64) : ''
  if (!version || !parseVersion(version)) throw new Error('更新清单的版本号无效')
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('更新清单缺少有效的 SHA-256 校验值')
  const size = Number(raw.size)
  if (
    !Number.isInteger(size) ||
    size < INSTALLER_MIN_BYTES ||
    size > INSTALLER_MAX_BYTES
  ) {
    throw new Error('更新清单的安装包大小无效')
  }
  if (typeof raw.url !== 'string' || !raw.url.trim()) {
    throw new Error('更新清单缺少安装包下载地址')
  }
  const urls = collectPayloadUrls([raw.url], raw.mirrors, manifestUrl, '更新清单的安装包地址')
  if (urls.length === 0) throw new Error('更新清单缺少安装包下载地址')

  let pageUrl: string | null = null
  if (typeof raw.pageUrl === 'string' && raw.pageUrl.trim()) {
    try {
      pageUrl = assertRemoteUrl(raw.pageUrl.trim(), '发布页地址').toString()
    } catch {
      pageUrl = null
    }
  }
  const publishedAtRaw = typeof raw.publishedAt === 'string' ? Date.parse(raw.publishedAt) : NaN
  return {
    version,
    urls,
    size,
    sha256,
    pageUrl,
    publishedAt: Number.isFinite(publishedAtRaw) ? publishedAtRaw : null,
    notes: parseNotes(raw.notes),
    mandatory: raw.mandatory === true,
    incremental: parseIncremental(raw.incremental, manifestUrl)
  }
}

/** 主地址 + 最多 5 个镜像，去重后逐个过一遍地址安全校验。 */
function collectPayloadUrls(
  primary: readonly string[],
  mirrors: unknown,
  base: URL,
  label: string
): string[] {
  const rawUrls = [...primary]
  if (Array.isArray(mirrors)) {
    for (const mirror of mirrors.slice(0, 5)) {
      if (typeof mirror === 'string') rawUrls.push(mirror)
    }
  }
  const urls: string[] = []
  for (const candidate of rawUrls) {
    let url: URL
    try {
      url = new URL(candidate.trim(), base)
    } catch {
      throw new Error(label)
    }
    const checked = assertRemoteUrl(url.toString(), label)
    if (!urls.includes(checked.toString())) urls.push(checked.toString())
  }
  return urls
}

/** 解析清单/缓存里的增量包描述；任何字段不合法都视为没有增量包。 */
function parseIncremental(raw: unknown, manifestUrl: URL | null): IncrementalPayload | null {
  if (!isRecord(raw)) return null
  const sha256 = typeof raw.sha256 === 'string' ? raw.sha256.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null
  const size = Number(raw.size)
  if (!Number.isInteger(size) || size < INSTALLER_MIN_BYTES || size > INSTALLER_MAX_BYTES) {
    return null
  }
  if (typeof raw.url !== 'string' || !raw.url.trim()) return null
  // 增量包地址和安装包一样要求 HTTPS；base 为 null 表示清单本身也没有确定来源。
  const base = manifestUrl ?? new URL('https://localhost/')
  const urls = collectPayloadUrls([raw.url], raw.mirrors, base, '增量包地址')
  return urls.length ? { urls, size, sha256 } : null
}

/**
 * 本机是否支持 asar 替换式增量更新。
 *
 * 判断依据只有一处：安装包在构建时写入的 `resources/update-capability.json`。
 * 过去还要求 `disableAsarIntegrity: true`——因为打包时换掉 app.asar 会让 Electron 内嵌的
 * 完整性校验拒绝启动。现在改为「默认开启完整性校验 + 只有能力标记声明 asarSwap 时才关闭」，
 * 于是这个标记同时承担两件事：告诉旧版本该退回完整包，也告诉打包脚本该关哪一档校验。
 */
export function asarSwapSupported(
  options: {
    platform?: NodeJS.Platform
    /** 读取 update-capability.json 原文；不存在时返回 null。 */
    readCapability?: () => string | null
    hasAsar?: boolean
  } = {}
): boolean {
  const platform = options.platform ?? process.platform
  const hasAsar =
    options.hasAsar ??
    (() => {
      try {
        return existsSync(join(process.resourcesPath, 'app.asar'))
      } catch {
        return false
      }
    })()
  const readCapability =
    options.readCapability ??
    (() => {
      try {
        return readFileSync(join(process.resourcesPath, 'update-capability.json'), 'utf8')
      } catch {
        return null
      }
    })
  if (platform !== 'win32' || !hasAsar) return false
  try {
    const raw = readCapability()
    if (!raw) return false
    const capability = JSON.parse(raw) as { asarSwap?: unknown }
    // 只有当安装包明确声明支持时才走增量：批量替换正在使用的 app.asar 风险高，
    // 旧安装包没有这个标记，必须退回完整包。
    return capability.asarSwap === true
  } catch {
    return false
  }
}

function canAsarSwap(): boolean {
  if (!app.isPackaged) return false
  return asarSwapSupported()
}

/** 检查更新后按本机能力选定载荷，并把展示大小切换为实际要下载的包。 */
function applyPayloadSelection(release: ReleaseFile): void {
  const use = Boolean(release.incremental) && canAsarSwap()
  release.useIncremental = use
  release.info = {
    ...release.info,
    size: use && release.incremental ? release.incremental.size : release.size,
    incremental: use,
    fullSize: use ? release.size : null
  }
}

function payloadOf(release: ReleaseFile): IncrementalPayload {
  if (release.useIncremental && release.incremental) return release.incremental
  return { urls: release.urls, size: release.size, sha256: release.sha256 }
}

function parseManifest(raw: unknown, manifestUrl: URL): ReleaseFile {
  const parsed = parseUpdateManifest(raw, manifestUrl)
  return {
    version: parsed.version,
    urls: parsed.urls,
    size: parsed.size,
    sha256: parsed.sha256,
    source: 'manifest',
    fetchedAt: Date.now(),
    rateLimitedUntil: null,
    incremental: parsed.incremental,
    useIncremental: false,
    info: {
      version: parsed.version,
      notes: parsed.notes,
      publishedAt: parsed.publishedAt,
      size: parsed.size,
      mandatory: parsed.mandatory,
      pageUrl: parsed.pageUrl,
      incremental: false,
      fullSize: null
    }
  }
}

function githubApiError(status: number, remaining: string | null): Error {
  if (status === 403 && remaining === '0') {
    return new Error('GitHub API 请求次数已达上限（每小时 60 次），请稍后再试')
  }
  if (status === 429) return new Error('GitHub API 请求过于频繁，请稍后再试')
  if (status === 404) return new Error('GitHub Release 不存在，或仓库不是公开仓库')
  return new Error(`GitHub API 返回 HTTP ${status}`)
}

/**
 * 用 GitHub Release 元数据直接生成更新信息，避免请求 github.com。
 * Release body 作为更新说明，安装包大小与 SHA-256 来自官方 asset digest。
 */
async function fetchGitHubRelease(
  source: GitHubReleaseSource,
  cache: CachedRelease | null
): Promise<ReleaseFile> {
  const headers: Record<string, string> = {
    'User-Agent': `WindletterLauncher/${app.getVersion()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  }
  if (cache?.etag) headers['If-None-Match'] = cache.etag
  const response = await fetch(source.apiUrl, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS)
  })
  if (response.status === 304) {
    if (!cache) throw new Error('GitHub API 返回 304，但没有可用缓存')
    // 304 表示 Release 没有变化，可直接复用已验证的缓存，节省清单传输。
    const refreshed = { ...cache, fetchedAt: Date.now() }
    const release = cachedToRelease(refreshed, 'api', refreshed.fetchedAt)
    await clearRateLimit(source.apiUrl.toString())
    await writeReleaseCache(source.apiUrl.toString(), cache.etag, release)
    return release
  }
  if (!response.ok) {
    const remaining = response.headers.get('x-ratelimit-remaining')
    if (response.status === 429 || (response.status === 403 && remaining === '0')) {
      const parsed = parseRateLimitUntil(response.headers)
      const until = parsed && parsed > Date.now() ? parsed : Date.now() + 60 * 60_000
      await writeRateLimit(source.apiUrl.toString(), until)
      throw new GitHubRateLimitError(
        `GitHub API 限额，${formatRateLimitTime(until)} 后恢复`,
        until
      )
    }
    throw githubApiError(response.status, remaining)
  }
  const etag = response.headers.get('etag') ?? ''
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > GITHUB_API_MAX_BYTES) throw new Error('GitHub Release 信息过大，已拒绝读取')
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > GITHUB_API_MAX_BYTES) {
    throw new Error('GitHub Release 信息过大，已拒绝读取')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('GitHub API 返回的不是有效 JSON')
  }
  if (!isRecord(raw)) throw new Error('GitHub Release 数据格式不正确')

  const version = String(raw.tag_name ?? '')
    .trim()
    .replace(/^v/i, '')
    .slice(0, 64)
  if (!version || !parseVersion(version)) throw new Error('GitHub Release 的版本号无效')

  const assets = Array.isArray(raw.assets) ? raw.assets.filter(isRecord) : []
  const installer = pickInstallerAsset(assets, version)
  if (!installer) throw new Error('GitHub Release 中没有 Windows 安装包')

  const size = Number(installer.size)
  if (
    !Number.isInteger(size) ||
    size < INSTALLER_MIN_BYTES ||
    size > INSTALLER_MAX_BYTES
  ) {
    throw new Error('GitHub Release 的安装包大小无效')
  }
  const digest = typeof installer.digest === 'string' ? installer.digest.trim().toLowerCase() : ''
  const digestMatch = /^sha256:([0-9a-f]{64})$/.exec(digest)
  if (!digestMatch) {
    throw new Error('GitHub Release 未提供安装包 SHA-256，无法校验')
  }
  const sha256 = digestMatch[1]

  const urls: string[] = []
  if (typeof installer.url === 'string' && installer.url.trim()) {
    const assetUrl = assertRemoteUrl(installer.url.trim(), 'GitHub 安装包地址')
    if (assetUrl.hostname.toLowerCase() !== 'api.github.com') {
      throw new Error('GitHub 安装包地址不在官方 API 域名')
    }
    urls.push(assetUrl.toString())
  }
  if (
    typeof installer.browser_download_url === 'string' &&
    installer.browser_download_url.trim()
  ) {
    try {
      const browserUrl = assertRemoteUrl(
        installer.browser_download_url.trim(),
        'GitHub 安装包地址'
      )
      const browser = browserUrl.toString()
      // 官方 API 资产在部分网络很慢；镜像只负责搬运，完整性仍由上面的官方 digest 校验。
      for (const prefix of ['https://ghfast.top/', 'https://gh-proxy.com/']) {
        try {
          const mirror = assertRemoteUrl(`${prefix}${browser}`, 'GitHub 安装包镜像')
          if (!urls.includes(mirror.toString())) urls.push(mirror.toString())
        } catch {
          /* 忽略不可用的镜像地址 */
        }
      }
      if (!urls.includes(browser)) urls.push(browser)
    } catch {
      /* 浏览地址只作为备用，不合法时忽略 */
    }
  }
  if (urls.length === 0) throw new Error('GitHub Release 缺少安装包下载地址')

  let pageUrl: string | null = null
  if (typeof raw.html_url === 'string' && raw.html_url.trim()) {
    try {
      pageUrl = assertRemoteUrl(raw.html_url.trim(), '发布页地址').toString()
    } catch {
      pageUrl = null
    }
  }
  const publishedAtRaw =
    typeof raw.published_at === 'string' ? Date.parse(raw.published_at) : NaN
  let incremental: IncrementalPayload | null = null
  // 同样只认本次 tag 版本的增量包，避免把旧版本的 asar 装进新版本目录。
  const incAsset = assets.find(
    (asset) =>
      typeof asset.name === 'string' &&
      /^incremental-.*\.zip$/i.test(asset.name) &&
      asset.name.includes(version)
  )
  if (incAsset) {
    const incSize = Number(incAsset.size)
    const incDigest = /^sha256:([0-9a-f]{64})$/.exec(
      typeof incAsset.digest === 'string' ? incAsset.digest.trim().toLowerCase() : ''
    )
    if (
      Number.isInteger(incSize) &&
      incSize >= INSTALLER_MIN_BYTES &&
      incSize <= INSTALLER_MAX_BYTES &&
      incDigest
    ) {
      const incUrls: string[] = []
      if (typeof incAsset.url === 'string' && incAsset.url.trim()) {
        try {
          const apiUrl = assertRemoteUrl(incAsset.url.trim(), 'GitHub 增量包地址')
          if (apiUrl.hostname.toLowerCase() === 'api.github.com') incUrls.push(apiUrl.toString())
        } catch {
          /* 忽略不合法地址 */
        }
      }
      if (typeof incAsset.browser_download_url === 'string' && incAsset.browser_download_url.trim()) {
        try {
          const browser = assertRemoteUrl(
            incAsset.browser_download_url.trim(),
            'GitHub 增量包地址'
          ).toString()
          for (const prefix of ['https://ghfast.top/', 'https://gh-proxy.com/']) {
            try {
              const mirror = assertRemoteUrl(`${prefix}${browser}`, 'GitHub 增量包镜像')
              if (!incUrls.includes(mirror.toString())) incUrls.push(mirror.toString())
            } catch {
              /* 忽略不可用的镜像地址 */
            }
          }
          if (!incUrls.includes(browser)) incUrls.push(browser)
        } catch {
          /* 浏览地址只作为备用 */
        }
      }
      if (incUrls.length) incremental = { urls: incUrls, size: incSize, sha256: incDigest[1] }
    }
  }
  const release: ReleaseFile = {
    version,
    urls,
    size,
    sha256,
    source: 'api',
    fetchedAt: Date.now(),
    rateLimitedUntil: null,
    incremental,
    useIncremental: false,
    info: {
      version,
      notes: parseNotes(raw.body),
      publishedAt: Number.isFinite(publishedAtRaw) ? publishedAtRaw : null,
      size,
      mandatory: false,
      pageUrl,
      incremental: false,
      fullSize: null
    }
  }
  await clearRateLimit(source.apiUrl.toString())
  await writeReleaseCache(source.apiUrl.toString(), etag, release)
  return release
}

function rateLimitPath(): string {
  return join(getCacheDir(), 'updater-rate-limit.json')
}

function formatRateLimitTime(until: number): string {
  return new Date(until).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function parseRateLimitUntil(headers: { get(name: string): string | null }): number | null {
  const now = Date.now()
  const retryAfter = Number(headers.get('retry-after'))
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return now + retryAfter * 1000
  }
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0) {
    return reset * 1000
  }
  return null
}

async function readRateLimit(sourceUrl: string): Promise<number | null> {
  try {
    const rawText = await fs.readFile(rateLimitPath(), 'utf8')
    if (Buffer.byteLength(rawText, 'utf8') > RATE_LIMIT_MAX_BYTES) return null
    const raw: unknown = JSON.parse(rawText)
    if (!isRecord(raw) || raw.schema !== 1 || raw.source !== sourceUrl) return null
    const until = Number(raw.until)
    if (!Number.isFinite(until) || until <= Date.now()) {
      await clearRateLimit(sourceUrl)
      return null
    }
    return Math.min(until, Date.now() + RATE_LIMIT_MAX_AHEAD_MS)
  } catch {
    return null
  }
}

async function writeRateLimit(sourceUrl: string, until: number): Promise<void> {
  const now = Date.now()
  const safeUntil = Math.max(
    now + 60_000,
    Math.min(until, now + RATE_LIMIT_MAX_AHEAD_MS)
  )
  const payload: RateLimitFile = { schema: 1, source: sourceUrl, until: safeUntil }
  try {
    const target = rateLimitPath()
    await fs.mkdir(dirname(target), { recursive: true })
    const temp = `${target}.tmp`
    await fs.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    await fs.rename(temp, target)
  } catch {
    /* 退避写入失败时仍按本次响应处理 */
  }
}

async function clearRateLimit(sourceUrl: string): Promise<void> {
  try {
    const rawText = await fs.readFile(rateLimitPath(), 'utf8')
    const raw: unknown = JSON.parse(rawText)
    if (!isRecord(raw) || raw.source !== sourceUrl) return
    await fs.rm(rateLimitPath(), { force: true })
  } catch {
    /* no file */
  }
}

function releaseCachePath(): string {
  return join(getCacheDir(), 'updater-release-cache.json')
}

function cachedToRelease(
  cache: CachedRelease,
  source: LauncherUpdateSource,
  fetchedAt: number,
  rateLimitedUntil: number | null = null
): ReleaseFile {
  return {
    version: cache.release.version,
    urls: [...cache.release.urls],
    size: cache.release.size,
    sha256: cache.release.sha256,
    source,
    fetchedAt,
    rateLimitedUntil,
    incremental: cache.release.incremental
      ? {
          urls: [...cache.release.incremental.urls],
          size: cache.release.incremental.size,
          sha256: cache.release.incremental.sha256
        }
      : null,
    useIncremental: false,
    info: {
      version: cache.release.version,
      notes: [...cache.release.notes],
      publishedAt: cache.release.publishedAt,
      size: cache.release.size,
      mandatory: false,
      pageUrl: cache.release.pageUrl,
      incremental: false,
      fullSize: null
    }
  }
}

async function readReleaseCache(apiUrl: string): Promise<CachedRelease | null> {
  try {
    const target = releaseCachePath()
    const rawText = await fs.readFile(target, 'utf8')
    if (Buffer.byteLength(rawText, 'utf8') > RELEASE_CACHE_MAX_BYTES) return null
    const raw: unknown = JSON.parse(rawText)
    if (!isRecord(raw) || raw.schema !== 1 || raw.source !== apiUrl) return null
    if (!isRecord(raw.release)) return null
    const value = raw.release
    const version =
      typeof value.version === 'string' ? value.version.trim().slice(0, 64) : ''
    if (!version || !parseVersion(version)) return null
    const sha256 =
      typeof value.sha256 === 'string' ? value.sha256.trim().toLowerCase() : ''
    if (!/^[0-9a-f]{64}$/.test(sha256)) return null
    const size = Number(value.size)
    if (
      !Number.isInteger(size) ||
      size < INSTALLER_MIN_BYTES ||
      size > INSTALLER_MAX_BYTES
    ) {
      return null
    }
    const fetchedAt = Number(raw.fetchedAt)
    if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return null
    const etag = typeof raw.etag === 'string' ? raw.etag.slice(0, 300) : ''
    const urls: string[] = []
    if (Array.isArray(value.urls)) {
      for (const item of value.urls.slice(0, 5)) {
        if (typeof item !== 'string') continue
        try {
          const checked = assertRemoteUrl(item, '缓存安装包地址')
          if (!urls.includes(checked.toString())) urls.push(checked.toString())
        } catch {
          /* ignore invalid cached URL */
        }
      }
    }
    if (urls.length === 0) return null
    let pageUrl: string | null = null
    if (typeof value.pageUrl === 'string' && value.pageUrl.trim()) {
      try {
        pageUrl = assertRemoteUrl(value.pageUrl.trim(), '发布页地址').toString()
      } catch {
        pageUrl = null
      }
    }
    const publishedAt =
      typeof value.publishedAt === 'number' && Number.isFinite(value.publishedAt)
        ? value.publishedAt
        : null
    let incremental: CachedRelease['release']['incremental'] = null
    if (isRecord(value.incremental)) {
      const inc = value.incremental
      const incSha = typeof inc.sha256 === 'string' ? inc.sha256.trim().toLowerCase() : ''
      const incSize = Number(inc.size)
      const incUrls: string[] = []
      if (Array.isArray(inc.urls)) {
        for (const item of inc.urls.slice(0, 6)) {
          if (typeof item !== 'string') continue
          try {
            const checked = assertRemoteUrl(item, '缓存增量包地址')
            if (!incUrls.includes(checked.toString())) incUrls.push(checked.toString())
          } catch {
            /* ignore invalid cached URL */
          }
        }
      }
      if (
        /^[0-9a-f]{64}$/.test(incSha) &&
        Number.isInteger(incSize) &&
        incSize >= INSTALLER_MIN_BYTES &&
        incSize <= INSTALLER_MAX_BYTES &&
        incUrls.length
      ) {
        incremental = { urls: incUrls, size: incSize, sha256: incSha }
      }
    }
    return {
      schema: 1,
      source: apiUrl,
      etag,
      fetchedAt,
      release: {
        version,
        notes: parseNotes(value.notes),
        publishedAt,
        size,
        sha256,
        urls,
        pageUrl,
        incremental
      }
    }
  } catch {
    return null
  }
}

async function writeReleaseCache(
  apiUrl: string,
  etag: string,
  release: ReleaseFile
): Promise<void> {
  const target = releaseCachePath()
  const payload: CachedRelease = {
    schema: 1,
    source: apiUrl,
    etag: etag.slice(0, 300),
    fetchedAt: release.fetchedAt,
    release: {
      version: release.version,
      notes: [...release.info.notes],
      publishedAt: release.info.publishedAt,
      size: release.size,
      sha256: release.sha256,
      urls: [...release.urls],
      pageUrl: release.info.pageUrl,
      incremental: release.incremental
        ? {
            urls: [...release.incremental.urls],
            size: release.incremental.size,
            sha256: release.incremental.sha256
          }
        : null
    }
  }
  try {
    await fs.mkdir(dirname(target), { recursive: true })
    const temp = `${target}.tmp`
    await fs.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    await fs.rename(temp, target)
  } catch {
    /* 缓存失败不影响本次检查 */
  }
}

async function fetchLatestManifest(
  feedUrl: URL,
  timeoutMs = MANIFEST_TIMEOUT_MS
): Promise<ReleaseFile> {
  const response = await fetch(feedUrl, {
    headers: {
      'User-Agent': `WindletterLauncher/${app.getVersion()}`,
      Accept: 'application/json'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!response.ok) throw new Error(`更新源返回 HTTP ${response.status}`)
  const finalUrl = response.url ? assertRemoteUrl(response.url, '更新源地址') : feedUrl
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MANIFEST_MAX_BYTES) throw new Error('更新清单过大，已拒绝读取')
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > MANIFEST_MAX_BYTES) {
    throw new Error('更新清单过大，已拒绝读取')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('更新源返回的不是有效的 JSON 清单')
  }
  return parseManifest(raw, finalUrl)
}

async function fetchManifest(
  feedUrl: URL,
  allowFreshCache = false
): Promise<ReleaseFile> {
  const github = githubReleaseSource(feedUrl)
  if (!github) return fetchLatestManifest(feedUrl)
  const apiUrl = github.apiUrl.toString()
  const cache = await readReleaseCache(apiUrl)
  const rateLimitUntil = await readRateLimit(apiUrl)
  const now = Date.now()
  if (rateLimitUntil && rateLimitUntil > now) {
    if (cache) {
      return cachedToRelease(cache, 'cache', cache.fetchedAt, rateLimitUntil)
    }
    throw new GitHubRateLimitError(
      `GitHub API 限额，${formatRateLimitTime(rateLimitUntil)} 后恢复`,
      rateLimitUntil
    )
  }
  if (allowFreshCache && cache && now - cache.fetchedAt < AUTO_CHECK_CACHE_MS) {
    return cachedToRelease(cache, 'cache', cache.fetchedAt)
  }
  try {
    return await fetchGitHubRelease(github, cache)
  } catch (error) {
    const apiMessage = error instanceof Error ? error.message : 'GitHub API 请求失败'
    const until = error instanceof GitHubRateLimitError ? error.until : null
    if (!github.fallbackUrl && !cache) throw error
    if (github.fallbackUrl) {
      console.warn(`[updater] GitHub API 不可用，尝试 latest.json：${apiMessage}`)
      try {
        const manifest = await fetchLatestManifest(github.fallbackUrl, 8_000)
        // 清单通常比旧缓存新；写回缓存，避免下一次静默检查又用旧版本。
        await writeReleaseCache(apiUrl, '', manifest)
        return manifest
      } catch (fallbackError) {
        const fallbackMessage =
          fallbackError instanceof Error ? fallbackError.message : '清单请求失败'
        if (cache) {
          console.warn(
            `[updater] 清单也不可用，使用 ${new Date(cache.fetchedAt).toISOString()} 的缓存：${fallbackMessage}`
          )
          return cachedToRelease(cache, 'cache', cache.fetchedAt, until)
        }
        throw new Error(
          `GitHub API 不可用（${apiMessage}），备用清单也无法访问（${fallbackMessage}）`
        )
      }
    }
    if (cache) return cachedToRelease(cache, 'cache', cache.fetchedAt, until)
    throw error
  }
}

function friendlyUpdateError(error: unknown): string {
  if (error instanceof CancellationError) return '操作已取消'
  let message =
    error instanceof NetworkError
      ? error.message
      : error instanceof Error
        ? error.message
        : '更新操作失败'
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    message = '连接更新源超时，请检查网络后重试'
  }
  const cause = (error as { cause?: { code?: string; message?: string } } | null)?.cause
  const code = cause?.code ?? ''
  if (error instanceof TypeError || /fetch failed/i.test(message)) {
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      message = '无法解析更新源域名，请检查网络或更新源地址'
    } else if (code === 'ECONNREFUSED' || code === 'ECONNRESET') {
      message = '无法连接更新源，请检查地址是否可访问'
    } else if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') {
      message = '连接更新源超时，请检查网络后重试'
    } else if (/CERT|TLS|SSL/i.test(code)) {
      message = '更新源 HTTPS 证书校验失败'
    } else {
      message = '无法连接更新源，请检查网络或更新源地址'
    }
  }
  message = message.replace(/https?:\/\/\S+/gi, '[更新源]').replace(/\s+/g, ' ').trim()
  return message.slice(0, 300) || '更新操作失败'
}

function updateDir(): string {
  return join(getCacheDir(), UPDATE_DIR)
}

function safeVersionName(version: string): string {
  return version.replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 64) || 'latest'
}

function updatePayloadPath(release: ReleaseFile): string {
  const dir = updateDir()
  const name = release.useIncremental
    ? `incremental-${safeVersionName(release.version)}.zip`
    : `月月月启动器-${safeVersionName(release.version)}-setup.exe`
  const target = resolve(dir, name)
  if (!target.startsWith(`${resolve(dir)}\\`) && !target.startsWith(`${resolve(dir)}/`)) {
    throw new Error('更新文件路径无效')
  }
  return target
}

async function removeDownloadArtifacts(target: string): Promise<void> {
  const prefix = basename(target)
  const dir = dirname(target)
  let entries: string[] = []
  try {
    entries = await fs.readdir(dir)
  } catch {
    return
  }
  await Promise.all(
    entries
      .filter((entry) => entry === prefix || entry.startsWith(`${prefix}.`))
      .map((entry) => fs.rm(join(dir, entry), { recursive: true, force: true }).catch(() => undefined))
  )
}

async function cleanupUpdateFiles(keep?: string): Promise<void> {
  const dir = updateDir()
  let entries: string[] = []
  try {
    entries = await fs.readdir(dir)
  } catch {
    return
  }
  const keepName = keep ? basename(keep) : ''
  await Promise.all(
    entries
      .filter((entry) => {
        if (!keepName) return true
        return entry !== keepName && !entry.startsWith(`${keepName}.`)
      })
      .map((entry) => fs.rm(join(dir, entry), { recursive: true, force: true }).catch(() => undefined))
  )
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await fs.stat(path)).size
  } catch {
    return 0
  }
}

/** 单连接 `.part` 或分片 `.part.segN` 已落盘字节，用于续传时的真实进度。 */
async function partialBytes(target: string, total: number): Promise<number> {
  const part = `${target}.part`
  const single = await fileSize(part)
  if (single > 0) return Math.min(total, single)
  try {
    const meta = JSON.parse(await fs.readFile(`${part}.segments.json`, 'utf8')) as {
      count?: unknown
    }
    const count = Number(meta.count)
    if (!Number.isInteger(count) || count < 1 || count > 64) return 0
    let sum = 0
    for (let index = 0; index < count; index += 1) {
      sum += await fileSize(`${part}.seg${index}`)
    }
    return Math.min(total, sum)
  } catch {
    return 0
  }
}

async function sha256File(path: string): Promise<string> {
  return await new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

function percentOf(received: number, total: number): number | null {
  if (!total) return null
  return Math.max(0, Math.min(100, Math.round((received / total) * 1000) / 10))
}

function emitProgressTimed(force = false): void {
  const now = Date.now()
  if (!force && now - lastProgressEmit < 350) return
  lastProgressEmit = now
  publish()
}

export async function checkForLauncherUpdate(silent = false): Promise<LauncherUpdateState> {
  if (busy()) return snapshot()
  const sequence = ++checkSequence
  const before = currentState()
  update({
    phase: 'checking',
    silent,
    error: null,
    source: null,
    rateLimitedUntil: null,
    progress: { ...before.progress, speed: 0 }
  })
  try {
    const feed = resolveFeedUrl(getSettings().updateFeed)
    const release = await fetchManifest(feed, silent)
    if (sequence !== checkSequence) return snapshot()
    applyPayloadSelection(release)
    const comparison = compareLauncherVersions(release.version, app.getVersion())
    if (comparison > 0) {
      const sameRelease =
        availableRelease?.version === release.version &&
        availableRelease?.useIncremental === release.useIncremental
      availableRelease = release
      const keepReady = sameRelease && currentState().phase === 'ready'
      const keepCancelled = sameRelease && currentState().phase === 'cancelled'
      update({
        phase: keepReady ? 'ready' : keepCancelled ? 'cancelled' : 'available',
        info: release.info,
        error: null,
        checkedAt: release.fetchedAt,
        source: release.source,
        rateLimitedUntil: release.rateLimitedUntil,
        silent,
        progress: keepReady || keepCancelled
          ? currentState().progress
          : {
              received: 0,
              total: release.size,
              speed: 0,
              percent: 0
            }
      })
    } else {
      availableRelease = null
      update({
        phase: 'up-to-date',
        info: release.info,
        error: null,
        checkedAt: release.fetchedAt,
        source: release.source,
        rateLimitedUntil: release.rateLimitedUntil,
        silent,
        progress: { received: 0, total: release.size, speed: 0, percent: 0 }
      })
      void cleanupUpdateFiles()
    }
  } catch (error) {
    if (sequence !== checkSequence) return snapshot()
    availableRelease = null
    update({
      phase: 'error',
      info: null,
      error: friendlyUpdateError(error),
      checkedAt: Date.now(),
      source: null,
      rateLimitedUntil: error instanceof GitHubRateLimitError ? error.until : null,
      silent,
      progress: { received: 0, total: 0, speed: 0, percent: null }
    })
  }
  return snapshot()
}

/** 对完整包候选源做小流量测速并按速度排序；失败的源放到最后。 */
async function rankUpdateSources(urls: string[], signal: AbortSignal): Promise<string[]> {
  if (urls.length < 2) return urls
  const results = await Promise.all(
    urls.map(async (url) => {
      try {
        const timeout = AbortSignal.timeout(6_000)
        const speed = await probeSourceSpeed(url, 256 * 1024, AbortSignal.any([signal, timeout]))
        return { url, speed: speed && speed > 0 ? speed : -1 }
      } catch {
        return { url, speed: -1 }
      }
    })
  )
  const label = (r: { url: string; speed: number }): string => {
    let host = r.url
    try {
      host = new URL(r.url).hostname
    } catch {
      /* keep raw */
    }
    return `${host}=${r.speed > 0 ? Math.round(r.speed) + 'KB/s' : '失败'}`
  }
  console.info(`[updater] 更新源测速：${results.map(label).join('，')}`)
  const good = results.filter((r) => r.speed > 0).sort((a, b) => b.speed - a.speed)
  const bad = results.filter((r) => r.speed <= 0)
  return [...good, ...bad].map((r) => r.url)
}

export async function downloadLauncherUpdate(): Promise<LauncherUpdateState> {
  const started = currentState()
  if (downloading || started.phase === 'verifying' || started.phase === 'installing') {
    return snapshot()
  }
  const selected = availableRelease
  if (!selected || !started.info) {
    update({ phase: 'error', error: '没有可下载的更新，请先检查更新' })
    return snapshot()
  }
  if (started.phase === 'ready') return snapshot()
  const release: ReleaseFile = { ...selected, ...payloadOf(selected) }
  const target = updatePayloadPath(release)
  await fs.mkdir(dirname(target), { recursive: true })
  await cleanupUpdateFiles(target)
  // 复用已经下载并校验通过的安装包（例如下载完成后重启了启动器）：
  // 不再从头重下 100+ MB。现场实测 0.60.92 完整包早已就绪却被重新下载。
  if ((await fileSize(target)) === release.size) {
    const existingDigest = await sha256File(target)
    if (existingDigest.toLowerCase() === release.sha256.toLowerCase()) {
      update({
        phase: 'ready',
        info: release.info,
        error: null,
        checkedAt: Date.now(),
        progress: { received: release.size, total: release.size, speed: 0, percent: 100 }
      })
      return snapshot()
    }
    await fs.rm(target, { force: true }).catch(() => undefined)
  }
  downloading = true
  const controller = new AbortController()
  downloadController = controller
  const base = await partialBytes(target, release.size)
  let transferred = 0
  let speedWindowStart = Date.now()
  let speedWindowBytes = 0
  let lastByteAt = Date.now()
  let completed = false
  let artifactsRemoved = false
  lastProgressEmit = 0
  update({
    phase: 'downloading',
    info: release.info,
    error: null,
    silent: false,
    progress: {
      received: base,
      total: release.size,
      speed: 0,
      percent: percentOf(base, release.size)
    }
  })
  if (progressTimer) clearInterval(progressTimer)
  progressTimer = setInterval(() => {
    if (!downloading) return
    if (Date.now() - lastByteAt > 1500 && currentState().progress.speed !== 0) {
      update({ progress: { ...currentState().progress, speed: 0 } })
      publish()
    }
  }, 900)

  try {
    // 完整包候选源有多个（GitHub API 资产 / ghfast / gh-proxy / github.com）。
    // 先小流量测速，把快的排前面：本机实测 github 直连只有 ~36KB/s。
    let urls = [...release.urls]
    try {
      urls = await rankUpdateSources(urls, controller.signal)
    } catch {
      /* 测速失败保持原顺序 */
    }
    await downloadFile(urls, target, {
      size: release.size,
      signal: controller.signal,
      probeSources: release.urls.length > 1,
      probeBytes: release.size >= 32 * 1024 * 1024 ? 256 * 1024 : 0,
      multiSource: release.urls.length > 1,
      onBytes: (bytes) => {
        transferred += bytes
        lastByteAt = Date.now()
        const now = Date.now()
        if (now - speedWindowStart >= 400) {
          const elapsed = (now - speedWindowStart) / 1000
          const speed = elapsed > 0 ? (transferred - speedWindowBytes) / elapsed : 0
          speedWindowStart = now
          speedWindowBytes = transferred
          const received = Math.min(release.size, base + transferred)
          update(
            {
              progress: {
                received,
                total: release.size,
                speed: Math.max(0, speed),
                percent: percentOf(received, release.size)
              }
            },
            false
          )
          emitProgressTimed()
        }
      }
    })
    completed = true
    update({
      phase: 'verifying',
      progress: {
        received: release.size,
        total: release.size,
        speed: 0,
        percent: 100
      }
    })
    const actualSize = await fileSize(target)
    if (actualSize !== release.size) {
      await removeDownloadArtifacts(target)
      artifactsRemoved = true
      throw new Error('安装包大小与清单不一致，已删除下载文件')
    }
    const digest = await sha256File(target)
    if (digest.toLowerCase() !== release.sha256) {
      await removeDownloadArtifacts(target)
      artifactsRemoved = true
      throw new Error('安装包 SHA-256 校验失败，已删除下载文件')
    }
    update({
      phase: 'ready',
      info: release.info,
      error: null,
      checkedAt: Date.now(),
      progress: {
        received: release.size,
        total: release.size,
        speed: 0,
        percent: 100
      }
    })
  } catch (error) {
    if (error instanceof CancellationError || controller.signal.aborted) {
      const partial = await partialBytes(target, release.size)
      update({
        phase: 'cancelled',
        info: release.info,
        error: null,
        progress: {
          received: partial,
          total: release.size,
          speed: 0,
          percent: percentOf(partial, release.size)
        }
      })
    } else {
      const partial = artifactsRemoved
        ? 0
        : completed
          ? release.size
          : await partialBytes(target, release.size)
      update({
        phase: 'error',
        info: release.info,
        error: friendlyUpdateError(error),
        progress: {
          received: partial,
          total: release.size,
          speed: 0,
          percent: percentOf(partial, release.size)
        }
      })
    }
  } finally {
    downloading = false
    if (downloadController === controller) downloadController = null
    if (progressTimer) {
      clearInterval(progressTimer)
      progressTimer = null
    }
  }
  return snapshot()
}

export function cancelLauncherUpdate(): LauncherUpdateState {
  if (currentState().phase === 'downloading') downloadController?.abort()
  return snapshot()
}

export async function installLauncherUpdate(): Promise<LauncherUpdateState> {
  if (process.platform !== 'win32') {
    update({ phase: 'error', error: '当前系统暂不支持自动安装更新' })
    return snapshot()
  }
  const started = currentState()
  if (started.phase === 'installing' || started.phase === 'verifying') return snapshot()
  const selected = availableRelease
  if (!selected || !started.info) {
    update({ phase: 'error', error: '没有可安装的更新，请先检查并下载更新' })
    return snapshot()
  }
  if (started.phase !== 'ready') {
    update({ phase: 'error', error: '安装包尚未下载完成，请先下载更新' })
    return snapshot()
  }
  const release: ReleaseFile = { ...selected, ...payloadOf(selected) }
  const target = updatePayloadPath(release)
  update({
    phase: 'verifying',
    error: null,
    progress: { received: release.size, total: release.size, speed: 0, percent: 100 }
  })
  try {
    const actualSize = await fileSize(target)
    if (actualSize !== release.size) throw new Error('安装包不存在或大小异常，请重新下载')
    const digest = await sha256File(target)
    if (digest.toLowerCase() !== release.sha256) {
      await removeDownloadArtifacts(target)
      throw new Error('安装包校验失败，已删除损坏文件，请重新下载')
    }
    update({ phase: 'installing', error: null })
    if (release.useIncremental) {
      await installIncrementalUpdate(release, target)
    } else {
      await new Promise<void>((resolveSpawn, rejectSpawn) => {
        // /D 必须是最后一个参数且不能加引号。不指定的话 NSIS 会装到默认目录
        // %LOCALAPPDATA%\Programs\windletter-launcher，而不是用户原来的安装位置。
        const installDir = dirname(process.execPath)
        const child = spawn(
          target,
          ['--updated', '/S', '--force-run', `/D=${installDir}`],
          {
          cwd: dirname(target),
          detached: true,
          stdio: 'ignore',
          windowsHide: true
          }
        )
        child.once('error', (error) => rejectSpawn(error))
        child.once('spawn', () => {
          child.unref()
          resolveSpawn()
        })
      })
      setTimeout(() => quitForUpdate(), 700)
    }
  } catch (error) {
    update({
      phase: 'error',
      error: friendlyUpdateError(error),
      progress: { received: 0, total: release.size, speed: 0, percent: 0 }
    })
  }
  return snapshot()
}

/**
 * 增量安装：解压校验过的 zip，交给一个脱离进程的小脚本等启动器退出后
 * 备份并替换 resources/app.asar，再拉起新版本。脚本内容纯 ASCII，
 * 中文路径通过参数传入，避免批处理代码页问题。
 */
async function installIncrementalUpdate(release: ReleaseFile, zipPath: string): Promise<void> {
  const stage = join(updateDir(), `stage-${safeVersionName(release.version)}`)
  await fs.rm(stage, { recursive: true, force: true })
  await fs.mkdir(stage, { recursive: true })
  const zip = new AdmZip(zipPath)
  // 不用 extractAllTo：Electron 的 asar 补丁会对 *.asar 路径的 chmod 抛 ENOENT。
  // 逐条读出并落盘为 .payload 后缀，替换交给脱离进程的安装脚本完成。
  const allowed = new Map([
    ['app.asar', 'app.asar.payload'],
    ['playtime-watch.exe', 'playtime-watch.exe']
  ])
  let stagedAsarName = ''
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue
    const targetName = allowed.get(entry.entryName)
    if (!targetName) throw new Error('增量包含未知文件，已拒绝安装')
    const data = zip.readFile(entry)
    if (!data) throw new Error('增量包解压失败，请重新下载')
    await fs.writeFile(join(stage, targetName), data)
    if (entry.entryName === 'app.asar') stagedAsarName = targetName
  }
  const stagedAsar = join(stage, stagedAsarName || 'app.asar.payload')
  if ((await fileSize(stagedAsar)) < INSTALLER_MIN_BYTES) {
    throw new Error('增量包内容不完整（缺少 app.asar），请改用完整安装包')
  }
  const script = join(updateDir(), `apply-${safeVersionName(release.version)}.ps1`)
  const startedMarker = join(updateDir(), `apply-${safeVersionName(release.version)}.started`)
  const applyLog = join(updateDir(), `apply-${safeVersionName(release.version)}.log`)
  await fs.rm(startedMarker, { force: true }).catch(() => undefined)
  await fs.rm(applyLog, { force: true }).catch(() => undefined)
  const lines = buildIncrementalApplyScript(
    process.resourcesPath,
    stage,
    process.execPath,
    process.pid,
    startedMarker,
    applyLog
  )
  // 必须带 UTF-8 BOM：Windows PowerShell 5.1 按系统 ANSI 读取无 BOM 的 .ps1，
  // 中文安装路径（如 ...\月月月启动器\resources）会变乱码，导致找不到文件而更新失败。
  await fs.writeFile(script, renderIncrementalApplyScript(lines), 'utf8')
  {
    // 脚本自检：必须是 PowerShell 语法（不能出现 cmd 的 goto / :label / exit /b）。
    const structure = lines.join('\n')
    const cmdOnly = /(^|\n)\s*(goto\s|:\w+\s*$|exit\s+\/b)/m
    if (cmdOnly.test(structure) || !/\bexit 0\b/.test(structure)) {
      throw new Error('增量安装脚本自检失败，已取消安装')
    }
  }
  // 用 wscript.exe（GUI 子系统，本身不创建控制台）在隐藏窗口里拉起 PowerShell：
  // 实测 Node/Electron 以 detached 方式直接 spawn powershell.exe 时脚本根本不会执行
  // （无控制台的 DETACHED_PROCESS 下 PowerShell 挂起）；wscript + Run(..., 0, False) 可行。
  const launcher = join(updateDir(), `apply-${safeVersionName(release.version)}.vbs`)
  const psCommand = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}"`
  const vbs = [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run "${psCommand.replace(/"/g, '""')}", 0, False`
  ].join('\r\n') + '\r\n'
  // UTF-16LE + BOM：wscript 按 ANSI 读无 BOM 脚本，含中文的路径会乱码。
  await fs.writeFile(
    launcher,
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(vbs, 'utf16le')])
  )
  await new Promise<void>((resolveSpawn, rejectSpawn) => {
    const child = spawn('wscript.exe', ['//B', '//Nologo', launcher], {
      cwd: updateDir(),
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.once('error', (error) => rejectSpawn(error))
    child.once('spawn', () => {
      child.unref()
      resolveSpawn()
    })
  })
  // 握手：必须等脚本真的跑起来（写出 started 标记）后才退出应用。
  // 现场实测：点"安装并重启"后脚本文件已生成、旧进程也退出了，但 asar 没被替换——
  // 根因是 detached spawn 的 powershell 从未真正执行（见上）。
  let started = false
  for (let i = 0; i < 100; i += 1) {
    try {
      await fs.access(startedMarker)
      started = true
      break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  if (!started) {
    throw new Error('增量安装脚本未能启动（20 秒无响应）。请重试；若仍失败，请下载完整安装包。')
  }
  setTimeout(() => quitForUpdate(), 700)
}

/**
 * 增量替换脚本。由 `powershell -WindowStyle Hidden -File` 以脱离进程执行，不闪控制台窗口。
 *
 * 必须是**纯 PowerShell 语法**：不能用 cmd 的 `goto` / `:label` / `exit /b`，
 * 那些在 PowerShell 里会直接报 "not recognized" 并中断脚本（0.60.84 就是这样坏的）。
 *
 * 关键约束：
 * - 先等旧进程退出（Get-Process 轮询），最多 300 秒；超时直接放弃，绝不覆盖运行中的文件；
 * - 替换前确认暂存载荷存在，备份失败也要放弃；
 * - 覆盖失败才回滚，成功后先拉起新版本再清理暂存目录。
 */
export function buildIncrementalApplyScript(
  resourcesPath: string,
  stage: string,
  exe: string,
  pid: number,
  startedPath: string,
  logPath: string
): string[] {
  // 参数内联注入：powershell 宿主下用 $args 传含空格路径不可靠，直接写字面量。
  // 仅允许来自本进程的真实路径/PID，不含用户可控文本，注入风险为零。
  const res = resourcesPath.replace(/'/g, "''")
  const stg = stage.replace(/'/g, "''")
  const ex = exe.replace(/'/g, "''")
  const started = startedPath.replace(/'/g, "''")
  const logFile = logPath.replace(/'/g, "''")
  return [
    '$ErrorActionPreference = "Continue"',
    // 第一件事：写 started 标记与日志，告诉启动器"脚本已活着运行"，再进入等待。
    `$Started = '${started}'`,
    `$ApplyLog = '${logFile}'`,
    'try { Set-Content -LiteralPath $Started -Value "started" -Encoding ASCII -ErrorAction Stop } catch {}',
    'function Write-ApplyLog([string]$text) { try { Add-Content -LiteralPath $ApplyLog -Value ((Get-Date -Format "HH:mm:ss") + " " + $text) -Encoding UTF8 } catch {} }',
    'Write-ApplyLog "script started"',
    `$Res = '${res}'`,
    `$Stage = '${stg}'`,
    `$Exe = '${ex}'`,
    `$ProcId = ${pid}`,
    'Write-ApplyLog ("waiting for pid " + $ProcId)',
    // 等待旧进程退出：最多 300 次，每次 1 秒。
    '$exited = $false',
    'for ($i = 0; $i -lt 300; $i++) {',
    '  if (-not (Get-Process -Id $ProcId -ErrorAction SilentlyContinue)) { $exited = $true; break }',
    '  Start-Sleep -Seconds 1',
    '}',
    'if (-not $exited) { Write-ApplyLog "timeout waiting for old process"; exit 2 }',
    'Write-ApplyLog "old process exited"',
    // 载荷必须存在，否则放弃（不覆盖运行中的文件）。
    '$payload = Join-Path $Stage "app.asar.payload"',
    'if (-not (Test-Path -LiteralPath $payload)) { Write-ApplyLog "payload missing"; exit 2 }',
    '$target = Join-Path $Res "app.asar"',
    '$backup = Join-Path $Res "app.asar.bak"',
    'try { Copy-Item -LiteralPath $target -Destination $backup -Force -ErrorAction Stop } catch { Write-ApplyLog "backup failed"; exit 2 }',
    'Write-ApplyLog "backup created"',
    // 替换失败则回滚。
    'try {',
    '  Copy-Item -LiteralPath $payload -Destination $target -Force -ErrorAction Stop',
    '} catch {',
    '  Write-ApplyLog "copy failed, rolling back"',
    '  Copy-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue',
    '  exit 1',
    '}',
    'Write-ApplyLog "asar replaced"',
    '$watch = Join-Path $Stage "playtime-watch.exe"',
    'if (Test-Path -LiteralPath $watch) {',
    '  Copy-Item -LiteralPath $watch -Destination (Join-Path $Res "playtime-watch.exe") -Force -ErrorAction SilentlyContinue',
    '}',
    // 拉起新版本，再清理暂存目录。
    'Start-Process -FilePath $Exe -ArgumentList "--updated" -ErrorAction SilentlyContinue',
    'Write-ApplyLog "new version launched"',
    'Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue',
    'Write-ApplyLog "done"',
    'exit 0'
  ]
}

/**
 * 生成写盘用的脚本文本。**必须带 UTF-8 BOM**：Windows PowerShell 5.1 会把无 BOM 的
 * .ps1 按系统 ANSI（GBK）解码，安装路径里的中文字符全部乱码 → 找不到 resources / exe。
 * 0.60.87/0.60.88 的增量失败正是因为缺少 BOM。
 */
export function renderIncrementalApplyScript(lines: string[]): string {
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/** 启动成功后清掉增量替换留下的备份；能跑到这里说明新 asar 可用。 */
export async function cleanupAfterIncrementalSwap(): Promise<void> {
  if (process.platform !== 'win32' || !app.isPackaged) return
  await fs
    .rm(join(process.resourcesPath, 'app.asar.bak'), { force: true })
    .catch(() => undefined)
}
