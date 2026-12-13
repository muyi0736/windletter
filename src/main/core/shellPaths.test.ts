import { describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import {
  checkShellPath,
  collectShellPathRoots,
  isPathInside,
  shellPathError
} from './shellPaths'

/**
 * 打开/定位路径的白名单。威胁模型：渲染层被注入后调用 `ccl.app.openPath(...)`，
 * 让系统用默认程序打开任意文件（下载来的 exe 就成了执行入口）。
 * 因此这里要保证：启动器自己的目录和游戏目录树内放行，其余一律拒绝。
 */
const ROOT = process.platform === 'win32' ? 'C:\\Users\\tester\\AppData\\Roaming\\windletter' : '/home/tester/.config/windletter'
const GAME_DIR = join(ROOT, 'minecraft')
const CUSTOM_MC = process.platform === 'win32' ? 'D:\\MC\\1.20' : '/mnt/mc/1.20'

function roots() {
  return collectShellPathRoots({
    configDir: ROOT,
    cacheDir: join(ROOT, 'cache'),
    logDir: join(ROOT, 'logs'),
    settings: { gameDir: GAME_DIR, localPackFolders: ['D:\\packs'], versionFolders: [CUSTOM_MC] },
    instanceBaseDirs: [CUSTOM_MC],
    runtimeDirs: [join(ROOT, 'runtime')]
  })
}

describe('isPathInside', () => {
  it('把目录本身算作在内', () => {
    expect(isPathInside(ROOT, ROOT)).toBe(true)
  })

  it('子目录在内，相似前缀的兄弟目录不在内', () => {
    expect(isPathInside(ROOT, join(ROOT, 'minecraft', 'saves'))).toBe(true)
    expect(isPathInside(ROOT, resolve(ROOT, '..', 'windletter2'))).toBe(false)
    expect(isPathInside(ROOT, resolve(ROOT, '..', 'windletter-evil', 'x.exe'))).toBe(false)
  })

  it('用 .. 绕出去的路径不在内', () => {
    expect(isPathInside(GAME_DIR, join(GAME_DIR, '..', '..', 'Windows', 'System32'))).toBe(false)
    expect(isPathInside(GAME_DIR, join(GAME_DIR, 'saves', '..', '..', 'evil.exe'))).toBe(false)
  })
})

describe('collectShellPathRoots', () => {
  it('收集启动器目录、游戏目录、版本目录与实例子目录', () => {
    const list = roots().roots.map((item) => item.toLowerCase())
    expect(list).toContain(resolve(ROOT).toLowerCase())
    expect(list).toContain(resolve(GAME_DIR).toLowerCase())
    expect(list).toContain(resolve(CUSTOM_MC).toLowerCase())
    expect(list).toContain(resolve(CUSTOM_MC, 'mods').toLowerCase())
    expect(list).toContain(resolve(ROOT, 'runtime').toLowerCase())
  })

  it('重复路径只保留一份，空值与非绝对路径直接忽略', () => {
    const list = collectShellPathRoots({
      configDir: ROOT,
      cacheDir: ROOT,
      logDir: '',
      settings: { gameDir: GAME_DIR, localPackFolders: ['relative/path'], versionFolders: [ROOT] },
      instanceBaseDirs: ['', 'relative/dir']
    })
    const keys = list.roots.map((item) => item.toLowerCase())
    expect(keys.filter((key) => key === resolve(ROOT).toLowerCase())).toHaveLength(1)
    expect(keys.some((key) => key.includes('relative'))).toBe(false)
  })
})

describe('checkShellPath', () => {
  const allowed = roots()

  it('放行游戏目录内的文件', () => {
    const check = checkShellPath(allowed, join(GAME_DIR, 'saves', 'world', 'level.dat'))
    expect(check.ok).toBe(true)
    if (check.ok) expect(check.path).toBe(resolve(join(GAME_DIR, 'saves', 'world', 'level.dat')))
  })

  it('放行自定义版本目录里的版本子目录', () => {
    expect(checkShellPath(allowed, join(CUSTOM_MC, 'crash-reports', 'crash-1.txt')).ok).toBe(true)
  })

  it('拒绝游戏目录之外的文件', () => {
    const outside = process.platform === 'win32' ? 'C:\\Windows\\System32\\calc.exe' : '/usr/bin/env'
    const check = checkShellPath(allowed, outside)
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.reason).toContain('允许打开')
  })

  it('拒绝用 .. 从游戏目录爬出去的路径', () => {
    const escape =
      process.platform === 'win32'
        ? join(GAME_DIR, '..', '..', '..', 'Windows', 'notepad.exe')
        : join(GAME_DIR, '..', '..', '..', 'usr', 'bin', 'sh')
    expect(checkShellPath(allowed, escape).ok).toBe(false)
  })

  it('拒绝空值与非字符串', () => {
    expect(checkShellPath(allowed, '').ok).toBe(false)
    expect(checkShellPath(allowed, '   ').ok).toBe(false)
    expect(checkShellPath(allowed, null).ok).toBe(false)
    expect(checkShellPath(allowed, 42).ok).toBe(false)
  })

  it('独立文件必须精确命中白名单', () => {
    const outsideDir = process.platform === 'win32' ? 'C:\\Temp\\windletter-crash' : '/tmp/windletter-crash'
    const withFile = collectShellPathRoots({
      configDir: ROOT,
      cacheDir: join(ROOT, 'cache'),
      logDir: join(ROOT, 'logs'),
      settings: { gameDir: GAME_DIR, localPackFolders: [], versionFolders: [] },
      instanceBaseDirs: [],
      extraFiles: [{ label: '本次崩溃报告', path: join(outsideDir, 'latest.txt') }]
    })
    expect(checkShellPath(withFile, join(outsideDir, 'latest.txt')).ok).toBe(true)
    // 同一个目录下的别的文件没有登记，不放行；目录本身也不在白名单里。
    expect(checkShellPath(withFile, join(outsideDir, 'other.txt')).ok).toBe(false)
    expect(checkShellPath(withFile, outsideDir).ok).toBe(false)
  })

  it('错误信息不泄露路径细节之外的内部状态', () => {
    const outside = process.platform === 'win32' ? 'C:\\Temp\\x.exe' : '/tmp/x'
    expect(shellPathError(checkShellPath(allowed, outside))).toBe('拒绝打开：不在启动器允许打开的目录范围内')
    expect(shellPathError(checkShellPath(allowed, join(GAME_DIR, 'mods')))).toBe('')
  })
})
