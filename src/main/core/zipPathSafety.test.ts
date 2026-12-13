import { describe, expect, it } from 'vitest'
import { isInsideRoot, normalizeZipEntryName, planZipExtract, zipEntryProblem } from './zipPathSafety'

/**
 * 服务端包来自第三方，解压前必须挡掉越界路径。
 * 这些规则直接决定“一个恶意 ZIP 能不能写到临时目录外面”，所以逐条钉住。
 */

describe('zipEntryProblem', () => {
  it('普通相对路径放行', () => {
    expect(zipEntryProblem('mods/foo.jar')).toBeNull()
    expect(zipEntryProblem('server.properties')).toBeNull()
    expect(zipEntryProblem('config/sub dir/a.json')).toBeNull()
    expect(zipEntryProblem('mods\\foo.jar')).toBeNull()
  })

  it('绝对路径、盘符、UNC 一律拒绝', () => {
    expect(zipEntryProblem('/etc/passwd')).toContain('绝对路径')
    expect(zipEntryProblem('C:/Windows/System32/x.dll')).toContain('绝对路径')
    expect(zipEntryProblem('C:\\Windows\\x.dll')).toContain('绝对路径')
    expect(zipEntryProblem('\\\\server\\share\\x')).toContain('绝对路径')
  })

  it('.. 段拒绝（只认完整的 .. 段，a..b 是正常文件名）', () => {
    expect(zipEntryProblem('../../../etc/passwd')).toContain('..')
    expect(zipEntryProblem('mods/../../evil.jar')).toContain('..')
    expect(zipEntryProblem('..\\evil.jar')).toContain('..')
    expect(zipEntryProblem('a..b/c..d')).toBeNull()
  })

  it('空条目名与空字符拒绝', () => {
    expect(zipEntryProblem('')).toContain('空')
    expect(zipEntryProblem('   ')).toContain('空')
    expect(zipEntryProblem('mods/a\0b.jar')).toContain('空字符')
  })

  it('Windows 保留名与结尾点/空格拒绝', () => {
    expect(zipEntryProblem('CON')).toContain('保留名')
    expect(zipEntryProblem('nul.txt')).toContain('保留名')
    expect(zipEntryProblem('mods/COM1.jar')).toContain('保留名')
    expect(zipEntryProblem('mods/aux')).toContain('保留名')
    expect(zipEntryProblem('mods/a.')).toContain('结尾')
    expect(zipEntryProblem('mods/a ')).toContain('结尾')
    // console.txt 不是 CON，不能被前缀误伤
    expect(zipEntryProblem('console.txt')).toBeNull()
    expect(zipEntryProblem('mods/auxiliary.jar')).toBeNull()
  })
})

describe('normalizeZipEntryName', () => {
  it('统一分隔符并去掉前导斜杠', () => {
    expect(normalizeZipEntryName('a\\b\\c.jar')).toBe('a/b/c.jar')
    expect(normalizeZipEntryName('/a//b.jar')).toBe('a/b.jar')
  })
})

describe('isInsideRoot', () => {
  it('root 内部放行、外部与 root 自身拒绝', () => {
    const root = process.platform === 'win32' ? 'C:\\tmp\\check' : '/tmp/check'
    const sep = process.platform === 'win32' ? '\\' : '/'
    expect(isInsideRoot(root, `${root}${sep}mods${sep}foo.jar`)).toBe(true)
    expect(isInsideRoot(root, root)).toBe(false)
    expect(isInsideRoot(root, `${root}${sep}..${sep}evil.jar`)).toBe(false)
    expect(isInsideRoot(root, `${root}-sibling${sep}evil.jar`)).toBe(false)
  })
})

describe('planZipExtract', () => {
  it('规划出安全的相对路径列表', () => {
    const plan = planZipExtract(['server.properties', 'mods\\a.jar', 'mods/b.jar'])
    expect(plan.unsafe).toBeNull()
    expect(plan.entries.map((entry) => entry.safe)).toEqual([
      'server.properties',
      'mods/a.jar',
      'mods/b.jar'
    ])
  })

  it('任何一条不安全就整体拒绝，并给出条目名与原因', () => {
    const plan = planZipExtract(['server.properties', '../escape.jar'])
    expect(plan.unsafe).toContain('../escape.jar')
    expect(plan.unsafe).toContain('..')
    expect(plan.entries).toEqual([])
  })

  it('大小写重复条目只保留第一条（Windows 上会互相覆盖）', () => {
    const plan = planZipExtract(['mods/A.jar', 'MODS/a.jar'])
    expect(plan.unsafe).toBeNull()
    expect(plan.entries).toHaveLength(1)
    expect(plan.entries[0].safe).toBe('mods/A.jar')
  })

  it('文件和同名目录冲突时拒绝', () => {
    const plan = planZipExtract(['mods', 'mods/a.jar'])
    expect(plan.unsafe).toContain('同名目录')
  })

  it('目录条目（以 / 结尾）不参与文件冲突判定', () => {
    const plan = planZipExtract(['mods/', 'mods/a.jar'])
    expect(plan.unsafe).toBeNull()
  })
})
