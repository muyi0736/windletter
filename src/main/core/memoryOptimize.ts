import { app, BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import { selectMemoryTargets, type ProcessSnapshot } from './memoryTargets'

const execFileAsync = promisify(execFile)

export interface MemoryReleaseResult {
  beforeKb: number
  afterKb: number
  processes?: number
}

/**
 * 回收启动器和本用户的游戏进程的工作集。不申请管理员权限；
 * 深度清理（待机/已修改列表）在 index.ts 的独立入口中执行。
 *
 * scope 仍保留 'system' 这个取值，但已不再是“全系统每个进程”——
 * 只回收当前用户会话里的启动器、Java 与 Minecraft 工具进程（见 memoryTargets.ts）。
 */
export async function releaseMemory(
  scope: 'app' | 'system',
  signal?: AbortSignal
): Promise<MemoryReleaseResult> {
  const totalKb = (): number =>
    app.getAppMetrics().reduce((sum, metric) => sum + (metric.memory?.workingSetSize ?? 0), 0)
  const beforeKb = totalKb()
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      const dbg = win.webContents.debugger
      if (!dbg.isAttached()) dbg.attach('1.3')
      await dbg.sendCommand('HeapProfiler.collectGarbage').catch(() => undefined)
      await dbg
        .sendCommand('Memory.simulatePressureNotification', { level: 'critical' })
        .catch(() => undefined)
      dbg.detach()
    } catch {
      /* 调试器不可用时只做系统级回收 */
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 250))

  if (process.platform === 'win32' && scope === 'system') {
    try {
      const result = await releaseUserGameMemory(signal)
      if (result) return result
    } catch {
      /* 回退到只回收启动器自身 */
    }
  }

  const pids = [...new Set([process.pid, ...app.getAppMetrics().map((metric) => metric.pid)])]
  if (process.platform === 'win32' && pids.length > 0) {
    const script = `$code = @'
using System;
using System.Runtime.InteropServices;
public static class WindletterMemory {
  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr hProcess);
}
'@
Add-Type -TypeDefinition $code
Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { [WindletterMemory]::EmptyWorkingSet($_.Handle) | Out-Null }`
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 15000, signal }
    ).catch(() => undefined)
  }
  await new Promise((resolve) => setTimeout(resolve, 700))
  return { beforeKb, afterKb: totalKb() }
}

/**
 * 只回收“自己这一摊”的工作集。
 *
 * 旧实现是 `Get-Process | ForEach-Object { EmptyWorkingSet }`——全系统每个能拿到句柄的进程
 * 都会被回收，包括别人的用户会话、音频/输入法/杀毒/虚拟机等系统进程。这不属于启动器该有的权限，
 * 也会让正在全屏游戏或语音的机器卡一下。现在先用快照筛出候选 pid（memoryTargets.ts），
 * 再用 `(Get-Process -Id ...).WorkingSet` 估算释放量；快照拿不到时返回 null，由调用方回退到只回收自身。
 */
async function releaseUserGameMemory(signal?: AbortSignal): Promise<MemoryReleaseResult | null> {
  const selfPids = [...new Set([process.pid, ...app.getAppMetrics().map((metric) => metric.pid)])]
  const snapshot = `$ErrorActionPreference = 'Stop'
$snap = Get-CimInstance Win32_Process | ForEach-Object {
  $owner = $null
  try { $owner = (Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction Stop) } catch {}
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    name = [string]$_.Name
    sessionId = [int]$_.SessionId
    owner = if ($owner -and $owner.User) { "$($owner.Domain)\$($owner.User)" } else { $null }
  }
}
$snap | ConvertTo-Json -Compress -Depth 3 -AsArray`
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', snapshot],
    { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024, signal }
  )
  const raw = stdout.replace(/^\uFEFF/, '').trim()
  const parsed: unknown = raw ? JSON.parse(raw) : []
  const processes = (Array.isArray(parsed) ? parsed : [parsed])
    .map((item) => item as Partial<ProcessSnapshot>)
    .filter((item): item is ProcessSnapshot => typeof item?.pid === 'number' && typeof item.name === 'string')
  // 拿不到快照就当作失败，交给调用方回退——绝不因为“读不到列表”就退回全系统回收。
  if (!processes.length) return null
  const targets = selectMemoryTargets({
    processes,
    selfPids,
    currentUser: os.userInfo().username
      ? `${process.env.COMPUTERNAME || os.hostname()}\\${os.userInfo().username}`
      : null,
    currentSessionId: null
  })
  const apply = `$code = @'
using System;
using System.Runtime.InteropServices;
public static class WindletterMemory {
  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr hProcess);
}
'@
Add-Type -TypeDefinition $code
$count = 0
$before = [double]0
$after = [double]0
Get-Process -Id ${targets.join(',')} -ErrorAction SilentlyContinue | ForEach-Object {
  try {
    $before += $_.WorkingSet64
    if ([WindletterMemory]::EmptyWorkingSet($_.Handle)) { $script:count++ }
    $_.Refresh()
    $after += $_.WorkingSet64
  } catch {}
}
Start-Sleep -Milliseconds 400
[pscustomobject]@{ before = [double]$before; after = [double]$after; count = [int]$count } | ConvertTo-Json -Compress`
  const { stdout: applied } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', apply],
    { windowsHide: true, timeout: 30000, signal }
  )
  const result = JSON.parse(applied.replace(/^\uFEFF/, '').trim() || '{}') as {
    before?: number
    after?: number
    count?: number
  }
  if (typeof result.before !== 'number' || typeof result.after !== 'number') return null
  return {
    beforeKb: Math.round(result.before / 1024),
    afterKb: Math.round(result.after / 1024),
    processes: Number(result.count) || 0
  }
}
