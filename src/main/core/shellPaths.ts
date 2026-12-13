import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { LauncherSettings } from '../../shared/types'

/**
 * 主进程里“可以交给 shell 打开/定位”的目录白名单。
 *
 * 为什么要有它：`app:open-path` / `app:reveal-path` 原本只校验“非空字符串”，
 * 渲染层一旦被注入，这两个 IPC 就能让系统用默认程序打开任意文件——下载来的 .exe
 * 会被当成“打开文件”直接执行。现在限定为启动器自己的目录与游戏目录树。
 *
 * 这里只做纯字符串/路径判断，不碰 Electron 也不查文件系统，便于单元测试。
 * 真正存在性检查由调用方（index.ts）在 resolve() 之后用 stat 完成。
 */
export interface ShellPathTarget {
  /** 报错时用于提示的称呼，例如“运行目录”。 */
  label: string
  path: string
}

export interface ShellPathRoots {
  roots: string[]
  /** 白名单之外、但确实是启动器自己产出的文件（解压出的运行目录 exe 等）。 */
  files: ShellPathTarget[]
}

export type ShellPathCheck =
  | { ok: true; path: string; root: string }
  | { ok: false; reason: string }

function normalizeRoot(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || !isAbsolute(trimmed)) return ''
  return resolve(trimmed)
}

/** Windows 下路径大小写不敏感，比较前统一小写。 */
function comparable(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/**
 * 判断 target 是否在 root 之内。用 relative() 而不是 startsWith，
 * 这样 `C:\game2` 不会被 `C:\game` 误判为子目录。
 */
export function isPathInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  if (!rel) return true
  if (isAbsolute(rel)) return false
  return rel !== '..' && !rel.startsWith(`..${sep}`)
}

/** 版本目录里值得直接打开的常用子目录。 */
const INSTANCE_SUBDIRS = [
  'versions',
  'mods',
  'saves',
  'resourcepacks',
  'shaderpacks',
  'screenshots',
  'logs',
  'crash-reports',
  'config'
]

export interface ShellPathInput {
  configDir: string
  cacheDir: string
  logDir: string
  settings: Pick<LauncherSettings, 'gameDir' | 'localPackFolders' | 'versionFolders'>
  /** 每个实例实际使用的 minecraft 目录（InstanceSummary.baseDir 或回退后的 gameDir）。 */
  instanceBaseDirs: string[]
  /** 本次运行解压出的运行目录（临时 java 等）；目录内的文件允许打开。 */
  runtimeDirs?: string[]
  /** 额外允许单独打开的文件，例如本次崩溃报告。 */
  extraFiles?: ShellPathTarget[]
}

/** 汇总允许打开/定位的根目录与文件。重复项按大小写不敏感去重。 */
export function collectShellPathRoots(input: ShellPathInput): ShellPathRoots {
  const roots: string[] = []
  const seen = new Set<string>()
  const push = (value: unknown): void => {
    const path = normalizeRoot(value)
    if (!path) return
    const key = comparable(path)
    if (seen.has(key)) return
    seen.add(key)
    roots.push(path)
  }

  push(input.configDir)
  push(input.cacheDir)
  push(input.logDir)
  push(input.settings.gameDir)
  for (const folder of input.settings.versionFolders ?? []) push(folder)
  for (const folder of input.settings.localPackFolders ?? []) push(folder)
  for (const baseDir of input.instanceBaseDirs) {
    const path = normalizeRoot(baseDir)
    if (!path) continue
    push(path)
    for (const name of INSTANCE_SUBDIRS) push(resolve(path, name))
  }
  for (const dir of input.runtimeDirs ?? []) push(dir)

  const files: ShellPathTarget[] = []
  for (const file of input.extraFiles ?? []) {
    const path = normalizeRoot(file.path)
    if (path) files.push({ label: file.label, path })
  }
  return { roots, files }
}

/**
 * 校验一个待打开/定位的路径。命中白名单根目录（或其子目录）或白名单文件才放行。
 * 不做符号链接解析：这里限制的是“用户能点到哪”，不是保密边界，
 * 解析符号链接会让自定义游戏目录（常见做法）被误伤。
 */
export function checkShellPath(roots: ShellPathRoots, rawPath: unknown): ShellPathCheck {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return { ok: false, reason: '路径为空' }
  if (rawPath.length > 4096) return { ok: false, reason: '路径过长' }
  const resolved = resolve(rawPath.trim())
  const targetKey = comparable(resolved)
  for (const file of roots.files) {
    if (comparable(file.path) === targetKey) return { ok: true, path: file.path, root: file.path }
  }
  for (const root of roots.roots) {
    if (!isPathInside(root, resolved)) continue
    return { ok: true, path: resolved, root }
  }
  return { ok: false, reason: '不在启动器允许打开的目录范围内' }
}

/** 旧渲染层偶尔会传 ''，这里统一转成可读的错误信息。 */
export function shellPathError(check: ShellPathCheck): string {
  return check.ok ? '' : `拒绝打开：${check.reason}`
}
