/**
 * “优化系统内存”到底动哪些进程。
 *
 * 原先的实现对全系统每个进程都调 EmptyWorkingSet——包括别的用户的、系统关键进程
 * （音频、输入法、杀毒、虚拟机）——这超出启动器该有的权限范围，也容易让刚被
 * 回收工作集的全屏游戏/语音软件卡一下。现在只回收玩家能感知到收益的那一批：
 * 本启动器、本机当前用户启动的游戏 Java 进程，以及 Minecraft 相关工具。
 *
 * 纯函数：调用方传入进程快照（pid + 名称，Windows 上再加 SessionId/所有者），
 * 便于单元测试，不依赖 PowerShell 输出格式之外的任何东西。
 */
export interface ProcessSnapshot {
  pid: number
  name: string
  /** Windows 上的会话 id：只有当前用户的交互会话才有意义（System 进程是 0）。 */
  sessionId?: number | null
  /** 进程所有者的用户名，例如 `DESKTOP-1\muyi`；取不到时留空，按“未知”处理。 */
  owner?: string | null
}

export interface MemoryTargetFilterInput {
  processes: ProcessSnapshot[]
  /** 当前进程（启动器主进程）与它自己的子进程 pid。 */
  selfPids: number[]
  /** 当前用户名，例如 `DESKTOP-1\muyi`；空表示无法判断，此时只按会话 id 过滤。 */
  currentUser: string | null
  /** 当前交互会话 id；null 表示无法判断（例如 PowerShell 版本差异）。 */
  currentSessionId: number | null
  /** 正在运行的游戏 pid（允许回收，但不因此启动排队）。 */
  gamePids?: number[]
}

/** 允许回收的游戏/工具进程名（小写比较）。 */
const TARGET_NAMES = new Set([
  'javaw.exe',
  'java.exe',
  'mc-launcher.exe',
  'hmcl.exe',
  'pcl.exe',
  'pcl2.exe',
  'playtime-watch.exe'
])

/** 系统会话（服务、System、网络服务）绝不回收。 */
const PROTECTED_NAMES = new Set([
  'system',
  'system idle process',
  'registry',
  'memory compression',
  'secure system',
  'csrss.exe',
  'smss.exe',
  'wininit.exe',
  'winlogon.exe',
  'services.exe',
  'lsass.exe',
  'svchost.exe'
])

function sameUser(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  return a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase()
}

/**
 * 返回应当回收工作集的 pid 列表（去重、保持快照顺序）。
 * 规则：
 * 1. 启动器自身进程一律包含；
 * 2. 保护名单里的系统进程一律跳过，会话 0 的进程也跳过；
 * 3. 其余进程必须同时满足“当前用户”与“名字在目标名单内”，两者缺一不可。
 */
export function selectMemoryTargets(input: MemoryTargetFilterInput): number[] {
  const self = new Set(input.selfPids.filter((pid) => Number.isInteger(pid) && pid > 0))
  const result: number[] = []
  const seen = new Set<number>()
  const push = (pid: number): void => {
    if (seen.has(pid)) return
    seen.add(pid)
    result.push(pid)
  }
  for (const pid of self) push(pid)
  for (const process of input.processes) {
    if (!Number.isInteger(process.pid) || process.pid <= 0) continue
    if (self.has(process.pid)) continue
    const name = (process.name ?? '').trim().toLowerCase()
    if (!name || PROTECTED_NAMES.has(name)) continue
    if (process.sessionId === 0) continue
    if (
      input.currentSessionId !== null &&
      typeof process.sessionId === 'number' &&
      process.sessionId !== input.currentSessionId
    ) {
      continue
    }
    if (input.currentUser && !sameUser(process.owner, input.currentUser)) continue
    if (!TARGET_NAMES.has(name)) continue
    push(process.pid)
  }
  return result
}

/**
 * 生成 PowerShell 里筛候选进程的片段。真正决定“回收谁”的是上面的
 * selectMemoryTargets，这里只是保证 PowerShell 侧拿到的快照字段一致
 * （Get-Process 不带所有者和会话 id，所以要配合 Get-CimInstance）。
 */
export const PROCESS_SNAPSHOT_SCRIPT = `$targets = Get-CimInstance Win32_Process | Where-Object { $_.Name -match '(?i)^(java|javaw|mc-launcher|hmcl|pcl|pcl2|playtime-watch)\\.exe$' } | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; name = $_.Name; sessionId = [int]$_.SessionId; owner = $null } }`
