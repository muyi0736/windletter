import { describe, expect, it } from 'vitest'
import { buildIncrementalApplyScript } from './updater'

/**
 * 增量安装脚本是脱离进程执行的批处理，出错时会覆盖正在使用的 app.asar，
 * 所以这里按行固定住关键顺序：等待退出 → 检查载荷 → 备份 → 替换 → 失败回滚。
 */
describe('buildIncrementalApplyScript', () => {
  const lines = buildIncrementalApplyScript()

  const indexOf = (text: string) => lines.indexOf(text)

  it('引用四个参数且只在退出后动手', () => {
    expect(lines[0]).toBe('@echo off')
    expect(lines).toContain('set "RES=%~1"')
    expect(lines).toContain('set "STAGE=%~2"')
    expect(lines).toContain('set "EXE=%~3"')
    expect(lines).toContain('set "PID=%~4"')
    const wait = indexOf('tasklist /FI "PID eq %PID%" /NH 2>nul | find "%PID%" >nul')
    const swap = indexOf(':swap')
    expect(wait).toBeGreaterThan(-1)
    expect(swap).toBeGreaterThan(wait)
  })

  it('等待超时后直接放弃，不再覆盖 app.asar', () => {
    const timeout = lines.findIndex((line) => line.includes('GEQ %WAIT_SECONDS%'))
    expect(timeout).toBeGreaterThan(-1)
    expect(lines[timeout]).toBe('if %WAITED% GEQ %WAIT_SECONDS% goto waitfail')
    const waitSeconds = Number(
      /^set "WAIT_SECONDS=(\d+)"$/.exec(lines.find((line) => line.startsWith('set "WAIT_SECONDS=')) ?? '')?.[1]
    )
    expect(waitSeconds).toBeGreaterThanOrEqual(300)
    expect(lines).toContain(':waitfail')
  })

  it('替换前先确认载荷存在、先备份旧文件', () => {
    const exists = indexOf('if not exist "%STAGE%\\app.asar.payload" goto waitfail')
    const backup = indexOf('copy /y "%RES%\\app.asar" "%RES%\\app.asar.bak" >nul')
    const backupGuard = indexOf('if errorlevel 1 goto waitfail')
    const replace = indexOf('copy /y "%STAGE%\\app.asar.payload" "%RES%\\app.asar" >nul')
    const rollbackJump = indexOf('if errorlevel 1 goto rollback')
    expect(exists).toBeGreaterThan(indexOf(':swap') - 1)
    expect(backup).toBeGreaterThan(exists)
    expect(backupGuard).toBeGreaterThan(backup)
    expect(replace).toBeGreaterThan(backupGuard)
    expect(rollbackJump).toBeGreaterThan(replace)
    expect(indexOf(':rollback')).toBeGreaterThan(rollbackJump)
    expect(indexOf('copy /y "%RES%\\app.asar.bak" "%RES%\\app.asar" >nul')).toBeGreaterThan(indexOf(':rollback'))
  })

  it('每个标签分支都以 exit 收尾，避免落到下一段逻辑', () => {
    const labels = lines.filter((line) => line.startsWith(':'))
    expect(labels).toEqual([':wait', ':swap', ':rollback', ':waitfail'])
    const body = (label: string): string[] => {
      const start = indexOf(label)
      const next = labels
        .map((name) => indexOf(name))
        .filter((position) => position > start)
        .sort((a, b) => a - b)[0]
      return lines.slice(start + 1, next ?? lines.length)
    }
    // 等待循环只能靠 goto 离开，绝不能顺着落到 :swap 去覆盖文件
    const waitBody = body(':wait')
    expect(waitBody.some((line) => line.startsWith('goto '))).toBe(true)
    expect(waitBody.some((line) => line.startsWith('exit /b'))).toBe(false)
    expect(waitBody).not.toContain('exit')
    for (const label of [':swap', ':rollback', ':waitfail']) {
      const branch = body(label)
      expect(branch.some((line) => line.startsWith('exit /b')), `${label} 分支缺少 exit`).toBe(true)
      // exit 之后不允许再有可执行行，避免死代码掩盖逻辑错误
      const exitAt = branch.findIndex((line) => line.startsWith('exit /b'))
      expect(branch.slice(exitAt + 1)).toEqual([])
    }
  })

  it('先启动新版本再清理暂存目录', () => {
    const start = indexOf('start "" "%EXE%" --updated')
    const cleanup = lines.findIndex((line) => line.startsWith('rmdir /s /q "%STAGE%"'))
    expect(start).toBeGreaterThan(-1)
    expect(cleanup).toBeGreaterThan(start)
  })
})
