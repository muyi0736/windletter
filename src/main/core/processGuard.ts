import type { RunningGameInfo } from '../../shared/types'

/**
 * 结束进程前的身份校验。
 *
 * PID 会被系统复用：暂停启动、系统睡眠回来、或者加载器中途退出后重新拉起，
 * 我们手里的 pid 可能已经不是那个游戏了。直接 `taskkill /t /f` 会连同子进程树
 * 一起杀掉一个陌生进程（可能是别的窗口、也可能是用户挂着的东西）。所以在动手前
 * 必须先确认“这个 pid 属于我们启动的那个 Java 进程”：
 * 优先比对命令行里的游戏目录/版本号（和 runningGame.ts 同一套判据），
 * 取不到命令行时退回“进程名必须是 java(w).exe”。
 *
 * 纯函数，便于单元测试。
 */
export interface TerminateTarget {
  pid: number
  /** 已确认的命令行；为空表示查询失败或进程已退出。 */
  commandLine: string | null
  /** 进程映像名，例如 `javaw.exe`；取不到时为 null。 */
  image?: string | null
  /** 我们记录的、预期要结束的游戏目录。 */
  gameDir?: string | null
  /** 期望的版本 id，用作第二判据。 */
  versionId?: string | null
}

export type TerminateDecision =
  | { ok: true; reason: 'self' | 'command-line' | 'image' }
  | { ok: false; reason: string }

function comparablePath(value: string): string {
  return value.replace(/\//g, '\\').toLowerCase()
}

/** 只接受 .exe 名，避免把 'foo.exe bat' 之类的怪字符串当成进程名。 */
export function normalizeImageName(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim().split(/[\\/]/).pop() ?? ''
  return /^[A-Za-z0-9._ -]{1,120}\.exe$/i.test(name) ? name.toLowerCase() : null
}

export function decideTerminate(
  target: TerminateTarget,
  options: { selfPid: number; gamePid?: number | null }
): TerminateDecision {
  if (!Number.isInteger(target.pid) || target.pid <= 0) {
    return { ok: false, reason: '进程号无效' }
  }
  // 自己的子进程：调用方传进来的就是它刚 spawn 的对象，pid 由系统分配，不需要再证明身份。
  if (target.pid === options.gamePid || target.pid === options.selfPid) {
    return { ok: true, reason: 'self' }
  }
  const image = normalizeImageName(target.image)
  if (target.commandLine) {
    const command = comparablePath(target.commandLine)
    const gameDir = target.gameDir ? comparablePath(target.gameDir) : ''
    if (gameDir && command.includes(gameDir)) return { ok: true, reason: 'command-line' }
    const versionId = target.versionId?.trim().toLowerCase() ?? ''
    if (versionId && command.includes(versionId)) return { ok: true, reason: 'command-line' }
    return { ok: false, reason: '命令行里没有该实例的目录或版本号，可能已被系统复用' }
  }
  if (image === 'java.exe' || image === 'javaw.exe') return { ok: true, reason: 'image' }
  return { ok: false, reason: '无法确认该进程是游戏进程' }
}

/** 把游戏的运行记录转成校验入参。 */
export function terminateTargetFromRecord(
  pid: number,
  record: RunningGameInfo | null,
  details: { commandLine: string | null; image?: string | null }
): TerminateTarget {
  return {
    pid,
    commandLine: details.commandLine,
    image: details.image ?? null,
    gameDir: record?.gameDir ?? null,
    versionId: record?.versionId ?? null
  }
}
