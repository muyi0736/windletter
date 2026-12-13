import { isAbsolute, relative, resolve } from 'node:path'

/**
 * ZIP 包内路径的安全判定与解压计划。
 *
 * 服务端包来自第三方（服务器贴吧、网盘、聊天群），里面可能有：
 * - 绝对路径 / 盘符 / `..` 段，解压时跳出临时目录；
 * - Windows 保留设备名（CON、NUL、COM1…），落盘会失败或指到设备；
 * - 结尾的 `.` / 空格（Windows 会自动吞掉），导致同名文件互相覆盖；
 * - `a` 文件与 `a/b` 目录冲突，解压中途报错。
 *
 * 这里只做纯函数计算，不做 IO，方便单测把每条规则钉住。
 */

const ABSOLUTE = /^(?:[A-Za-z]:|\\\\|\/)/

/** Windows 上不能作为文件名的保留名（不区分大小写，且带扩展名也算，如 CON.txt）。 */
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|conin\$|conout\$|lpt[1-9])$/i

export interface ZipPathPlan {
  /** 安全条目：原始条目名 → 解压后的相对路径（统一用 `/`）。 */
  entries: Array<{ name: string; safe: string }>
  /** 第一条不安全条目的说明；没有则为 null。 */
  unsafe: string | null
}

/**
 * 把条目名归一成 ZIP 内部路径：统一分隔符、去掉开头的 `/`、去掉空段。
 * 只做形式归一，不做安全判定。
 */
export function normalizeZipEntryName(name: string): string {
  return name
    .replace(/\\/g, '/')
    .replace(/\0/g, '')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+/, '')
}

/** 判定单条 ZIP 条目名是否可安全落盘；安全返回 null，否则返回原因。 */
export function zipEntryProblem(rawName: string): string | null {
  if (!rawName || !rawName.trim()) return '条目名为空'
  if (rawName.includes('\0')) return '条目名包含空字符'
  const name = rawName.replace(/\\/g, '/')
  if (ABSOLUTE.test(name)) return '使用了绝对路径'
  const parts = name.split('/')
  if (parts.some((part) => part === '..')) return '包含 .. 路径段'
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part.endsWith('.') || part.endsWith(' ')) return `路径段 "${part}" 以点或空格结尾`
    const base = part.includes('.') ? part.slice(0, part.indexOf('.')) : part
    if (WINDOWS_RESERVED.test(base)) return `使用了 Windows 保留名 "${part}"`
  }
  return null
}

/** 目标路径必须落在 root 之内；返回 true 表示安全。 */
export function isInsideRoot(root: string, target: string): boolean {
  const base = resolve(root)
  const full = resolve(target)
  if (full === base) return false
  const rel = relative(base, full)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 规划整包解压：剔除不安全条目、拒绝文件/目录冲突。
 * 有任何一条不安全就是整体不通过——第三方包出现一条可疑路径时，
 * 说明打包过程本身不可信，逐条跳过只会让用户拿着半个服务端去开服。
 */
export function planZipExtract(names: string[]): ZipPathPlan {
  const seen = new Set<string>()
  const plan: ZipPathPlan = { entries: [], unsafe: null }
  const dirs = new Set<string>()
  for (const raw of names) {
    const problem = zipEntryProblem(raw)
    if (problem) {
      plan.unsafe = `${raw}（${problem}）`
      plan.entries = []
      return plan
    }
    const safe = normalizeZipEntryName(raw)
    if (!safe) continue
    const key = safe.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    plan.entries.push({ name: raw, safe })
    const parts = safe.split('/')
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/').toLowerCase())
  }
  for (const entry of plan.entries) {
    if (dirs.has(entry.safe.toLowerCase())) {
      plan.unsafe = `${entry.name}（既有同名目录又有同名文件，解压会冲突）`
      plan.entries = []
      return plan
    }
  }
  return plan
}
