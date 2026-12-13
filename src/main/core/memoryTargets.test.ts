import { describe, expect, it } from 'vitest'
import { selectMemoryTargets, type ProcessSnapshot } from './memoryTargets'
import { decideTerminate, normalizeImageName } from './processGuard'

/**
 * “优化系统内存”的筛选与“结束游戏进程”的身份校验。
 * 两件事的共性是：不能让启动器对不确定属于玩家的进程动手。
 */
const ME = 'DESKTOP-1\\muyi'

function snapshot(pid: number, name: string, extra: Partial<ProcessSnapshot> = {}): ProcessSnapshot {
  return { pid, name, sessionId: 1, owner: ME, ...extra }
}

describe('selectMemoryTargets', () => {
  const base = {
    selfPids: [100, 101],
    currentUser: ME,
    currentSessionId: 1
  }

  it('始终包含启动器自身进程', () => {
    expect(selectMemoryTargets({ ...base, processes: [] })).toEqual([100, 101])
  })

  it('回收当前用户启动的 java / javaw 进程', () => {
    const targets = selectMemoryTargets({
      ...base,
      processes: [snapshot(200, 'javaw.exe'), snapshot(201, 'java.exe')]
    })
    expect(targets).toEqual([100, 101, 200, 201])
  })

  it('跳过系统进程、会话 0 与保护名单里的进程', () => {
    const targets = selectMemoryTargets({
      ...base,
      processes: [
        snapshot(300, 'System', { sessionId: 0, owner: 'NT AUTHORITY\\SYSTEM' }),
        snapshot(301, 'svchost.exe', { owner: 'NT AUTHORITY\\SYSTEM' }),
        snapshot(302, 'lsass.exe', { owner: 'NT AUTHORITY\\SYSTEM' }),
        snapshot(303, 'javaw.exe', { sessionId: 0 })
      ]
    })
    expect(targets).toEqual([100, 101])
  })

  it('不碰别人的用户会话与别的用户的进程', () => {
    const targets = selectMemoryTargets({
      ...base,
      processes: [
        snapshot(400, 'javaw.exe', { owner: 'DESKTOP-1\\other' }),
        snapshot(401, 'javaw.exe', { sessionId: 2, owner: 'DESKTOP-1\\muyi' }),
        snapshot(402, 'javaw.exe', { owner: null })
      ]
    })
    expect(targets).toEqual([100, 101])
  })

  it('只回收名单里的游戏/工具进程，不碰浏览器与办公软件', () => {
    const targets = selectMemoryTargets({
      ...base,
      processes: [
        snapshot(500, 'chrome.exe'),
        snapshot(501, 'WINWORD.EXE'),
        snapshot(502, 'cod.exe'),
        snapshot(503, 'hmcl.exe'),
        snapshot(504, 'PCL2.exe'),
        snapshot(505, 'playtime-watch.exe')
      ]
    })
    expect(targets).toEqual([100, 101, 503, 504, 505])
  })

  it('拿不到用户名时也不放宽到全系统', () => {
    const targets = selectMemoryTargets({
      ...base,
      currentUser: null,
      processes: [snapshot(600, 'javaw.exe'), snapshot(601, 'chrome.exe')]
    })
    expect(targets).toEqual([100, 101, 600])
  })

  it('重复 pid 只出现一次，非法 pid 被忽略', () => {
    const targets = selectMemoryTargets({
      ...base,
      processes: [snapshot(100, 'javaw.exe'), snapshot(700, 'javaw.exe'), snapshot(700, 'javaw.exe'), snapshot(-1, 'javaw.exe')]
    })
    expect(targets).toEqual([100, 101, 700])
  })
})

describe('normalizeImageName', () => {
  it('接受常见进程名并统一小写', () => {
    expect(normalizeImageName('Javaw.EXE')).toBe('javaw.exe')
    expect(normalizeImageName('C:\\Tools\\java.exe')).toBe('java.exe')
  })

  it('拒绝带参数或空白的可疑字符串', () => {
    expect(normalizeImageName('java.exe /c calc')).toBeNull()
    expect(normalizeImageName('')).toBeNull()
    expect(normalizeImageName(null)).toBeNull()
  })
})

describe('decideTerminate', () => {
  const options = { selfPid: 10, gamePid: 20 }
  const gameDir = 'D:\\MC\\.minecraft'

  it('自己刚 spawn 的游戏进程直接放行', () => {
    expect(decideTerminate({ pid: 20, commandLine: null }, options)).toEqual({ ok: true, reason: 'self' })
  })

  it('命令行含游戏目录时放行', () => {
    const decision = decideTerminate(
      { pid: 30, commandLine: 'javaw -DgameDir=D:\\MC\\.minecraft -cp x net.minecraft.client.main.Main', gameDir },
      options
    )
    expect(decision.ok).toBe(true)
  })

  it('命令行含版本号时放行', () => {
    const decision = decideTerminate(
      { pid: 31, commandLine: 'javaw -version 1.20.1-forge-47 -cp caches/1.20.1-forge-47-fabric net.minecraft.client.Main', gameDir, versionId: '1.20.1-forge-47' },
      options
    )
    expect(decision.ok).toBe(true)
  })

  it('命令行对不上就拒绝（pid 可能已被复用）', () => {
    const decision = decideTerminate(
      { pid: 32, commandLine: 'C:\\Windows\\System32\\notepad.exe D:\\draft.txt', gameDir },
      options
    )
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.reason).toContain('可能已被系统复用')
  })

  it('取不到命令行时只认 java(w).exe', () => {
    expect(decideTerminate({ pid: 40, commandLine: null, image: 'javaw.exe' }, options).ok).toBe(true)
    expect(decideTerminate({ pid: 41, commandLine: null, image: 'chrome.exe' }, options).ok).toBe(false)
    expect(decideTerminate({ pid: 42, commandLine: null, image: null }, options).ok).toBe(false)
  })

  it('pid 非法一律拒绝', () => {
    expect(decideTerminate({ pid: 0, commandLine: null }, options).ok).toBe(false)
    expect(decideTerminate({ pid: -5, commandLine: null }, options).ok).toBe(false)
    expect(decideTerminate({ pid: 1.5, commandLine: null }, options).ok).toBe(false)
  })
})
