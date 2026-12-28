import { describe, expect, it } from 'vitest'
import { buildIncrementalApplyScript, renderIncrementalApplyScript } from './updater'

/**
 * 增量安装脚本由 powershell -WindowStyle Hidden -File 以脱离进程执行，出错时会覆盖正在
 * 使用的 app.asar，所以固定住关键顺序：等旧进程退出 → 检查载荷 → 备份 → 替换 → 失败回滚。
 * 必须是纯 PowerShell 语法（0.60.84 用 goto/:label/exit /b 导致 PowerShell 直接报错）。
 */
describe('buildIncrementalApplyScript', () => {
  const script = buildIncrementalApplyScript(
    'D:\\Program Files\\Windletter\\resources',
    'D:\\Program Files\\Windletter\\update\\stage-1',
    'D:\\Program Files\\Windletter\\月月月启动器.exe',
    4321,
    'D:\\Program Files\\Windletter\\update\\apply-0.60.92.started',
    'D:\\Program Files\\Windletter\\update\\apply-0.60.92.log'
  )
  const lines: string[] = script.filter((line) => line.trim().length > 0)
  const indexOf = (text: string): number => lines.findIndex((line) => line.trim() === text)
  const find = (re: RegExp): number => lines.findIndex((line) => re.test(line))

  it('是纯 PowerShell 语法，不含 cmd 的 goto / 标签 / exit /b', () => {
    expect(lines[0]).toBe('$ErrorActionPreference = "Continue"')
    expect(script.some((line) => /^\s*goto\b/.test(line))).toBe(false)
    expect(script.some((line) => /^\s*:\w+\s*$/.test(line))).toBe(false)
    expect(script.some((line) => /exit\s+\/b/.test(line))).toBe(false)
    expect(script[script.length - 1]).toBe('exit 0')
  })

  it('参数内联注入，不依赖 %~1', () => {
    expect(script.some((line) => line.includes('%~1'))).toBe(false)
    expect(script.some((line) => line.includes('D:\\Program Files\\Windletter\\resources'))).toBe(true)
    expect(script.some((line) => line.includes('4321'))).toBe(true)
    expect(script.some((line) => line.includes('月月月启动器.exe'))).toBe(true)
  })

  it('先等旧进程退出，超时则放弃且不覆盖', () => {
    const loop = find(/for \(\$i = 0; \$i -lt 300/)
    const guard = find(/if \(-not \$exited\) \{.*exit 2 \}/)
    const copy = find(/Copy-Item.*\$target/)
    expect(loop).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(loop)
    expect(copy).toBeGreaterThan(guard)
  })

  it('替换前确认载荷存在、先备份旧文件', () => {
    const payload = find(/app\.asar\.payload.*exit 2|Test-Path.*payload/)
    const backup = find(/Copy-Item.*\$target.*\$backup/)
    const replace = find(/Copy-Item.*\$payload.*\$target/)
    expect(payload).toBeGreaterThan(-1)
    expect(backup).toBeGreaterThan(-1)
    expect(replace).toBeGreaterThan(backup)
  })

  it('成功路径拉起新版本后再清理暂存', () => {
    const start = find(/Start-Process.*--updated/)
    const cleanup = find(/Remove-Item.*\$Stage/)
    expect(start).toBeGreaterThan(-1)
    expect(cleanup).toBeGreaterThan(start)
  })

  it('先写 started 标记握手，再进入等待循环', () => {
    const marker = find(/Set-Content -LiteralPath \$Started/)
    const wait = find(/for \(\$i = 0; \$i -lt 300/)
    expect(marker).toBeGreaterThan(-1)
    expect(wait).toBeGreaterThan(marker)
  })

  it('写盘脚本文本以 UTF-8 BOM 开头，中文路径在 PowerShell 5.1 才不乱码', () => {
    const content = renderIncrementalApplyScript(script)
    expect(content.charCodeAt(0)).toBe(0xfeff)
    // 中文路径原样保留（乱码会变成 鏈堟湀...）
    expect(content).toContain('月月月启动器.exe')
  })

  it('每个非零退出都能在脚本里找到对应路径（2=放弃, 1=回滚, 0=成功）', () => {
    const text = script.join('\n')
    expect(text).toMatch(/exit 2/)
    expect(text).toMatch(/exit 1/)
    expect(text).toMatch(/exit 0/)
  })
})
