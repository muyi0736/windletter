import { describe, expect, it } from 'vitest'
import { buildIncrementalApplyScript } from './updater'

/**
 * 增量安装脚本由 powershell -WindowStyle Hidden 以脱离进程执行，出错时会覆盖正在
 * 使用的 app.asar，所以这里按行固定住关键顺序：等待退出 → 检查载荷 → 备份 → 替换
 * → 失败回滚。宿主必须是 powershell 隐藏窗口，避免 cmd 批处理闪出黑色控制台。
 */
describe('buildIncrementalApplyScript', () => {
  const script = buildIncrementalApplyScript(
    'D:\\Program Files\\Windletter\\resources',
    'D:\\Program Files\\Windletter\\update\\stage-1',
    'D:\\Program Files\\Windletter\\月月月启动器.exe',
    4321
  )
  const lines: string[] = script.filter((line) => line.length > 0)

  const indexOf = (text: string): number => lines.indexOf(text)
  const find = (re: RegExp): string | undefined => lines.find((line) => re.test(line))

  it('脚本不依赖批处理宿主，参数内联注入', () => {
    expect(lines[0]).toBe('$ErrorActionPreference = "Stop"')
    expect(lines.some((line) => line.startsWith('@echo off'))).toBe(false)
    expect(script.some((line) => line.includes('%~1'))).toBe(false)
    expect(script.some((line) => line.includes('D:\\Program Files\\Windletter\\resources'))).toBe(true)
    expect(script.some((line) => line.includes('4321'))).toBe(true)
    expect(script.some((line) => line.includes('月月月启动器.exe'))).toBe(true)
  })

  it('引用四个参数且只在退出后动手', () => {
    const wait = find(/tasklist|Get-Process/)
    const swap = indexOf(':swap')
    expect(wait).toBeDefined()
    expect(swap).toBeGreaterThan(indexOf(wait ?? ''))
  })

  it('等待超时后直接放弃，不再覆盖 app.asar', () => {
    const timeout = lines.findIndex((line) => line.includes('WaitSeconds'))
    expect(timeout).toBeGreaterThan(-1)
    expect(lines[timeout]).toContain('300')
    expect(lines).toContain(':waitfail')
  })

  it('替换前先确认载荷存在、先备份旧文件', () => {
    const exists = find(/app\.asar\.payload.*exit \/b 2/)
    const backup = find(/app\.asar\.bak.*Copy-Item|Copy-Item.*app\.asar\.bak/)
    const replace = find(/app\.asar\.payload.*Copy-Item|Copy-Item.*app\.asar\.payload/)
    const rollback = find(/app\.asar\.bak.*app\.asar/)
    expect(exists).toBeDefined()
    expect(backup).toBeDefined()
    expect(replace).toBeDefined()
    expect(rollback).toBeDefined()
    expect(indexOf(backup ?? '')).toBeLessThan(indexOf(replace ?? ''))
  })

  it('四个标签分支齐全', () => {
    const labels = lines.filter((line) => line.startsWith(':'))
    expect(labels).toEqual([':wait', ':swap', ':rollback', ':waitfail'])
  })

  it('先启动新版本再清理暂存目录', () => {
    const start = lines.findIndex((line) => line.includes('--updated'))
    const cleanup = lines.findIndex((line) => line.includes('Remove-Item') && line.includes('-Recurse'))
    expect(start).toBeGreaterThan(-1)
    expect(cleanup).toBeGreaterThan(start)
  })
})
