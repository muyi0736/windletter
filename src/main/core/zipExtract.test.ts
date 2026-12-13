import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { extractZipSafely } from './zipExtract'

let dirs: string[] = []

async function tempDir(): Promise<string> {
  const base = join(process.cwd(), '.tmp-test', `zip-${Math.random().toString(36).slice(2)}`)
  await fs.mkdir(base, { recursive: true })
  dirs.push(base)
  return base
}

/**
 * adm-zip 在 addFile 时会自己清洗条目名（`..`、前导斜杠都会被吃掉），
 * 所以“恶意包”必须直接改 entryName 模拟真实 ZIP 里的原始条目名——
 * 这正是第三方服务端包可能带来的形态。
 */
function renameEntries(zip: AdmZip, mapping: Record<string, string>): void {
  for (const entry of zip.getEntries()) {
    const next = mapping[entry.entryName]
    if (next) entry.entryName = next
  }
}

afterEach(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  dirs = []
})

describe('extractZipSafely', () => {
  it('正常包按目录结构解压', async () => {
    const root = await tempDir()
    const zip = new AdmZip()
    zip.addFile('server.properties', Buffer.from('port=25565\n'))
    zip.addFile('mods/a.jar', Buffer.from('jar'))
    zip.addFile('empty/.keep', Buffer.alloc(0))
    const result = await extractZipSafely(zip, join(root, 'out'))
    expect(result.unsafe).toBeNull()
    expect(result.files).toBe(3)
    expect(await fs.readFile(join(root, 'out', 'server.properties'), 'utf8')).toBe('port=25565\n')
    expect(await fs.readFile(join(root, 'out', 'mods', 'a.jar'), 'utf8')).toBe('jar')
    const keep = await fs.stat(join(root, 'out', 'empty', '.keep'))
    expect(keep.size).toBe(0)
  })

  it('含 .. 的条目整体拒绝，一个文件都不落盘', async () => {
    const root = await tempDir()
    const zip = new AdmZip()
    zip.addFile('server.properties', Buffer.from('ok'))
    zip.addFile('escape.jar', Buffer.from('evil'))
    renameEntries(zip, { 'escape.jar': 'mods/../../escape.jar' })
    const result = await extractZipSafely(zip, join(root, 'out'))
    expect(result.unsafe).toContain('escape.jar')
    expect(result.unsafe).toContain('..')
    expect(result.files).toBe(0)
    expect(await fs.access(join(root, 'escape.jar')).then(() => true, () => false)).toBe(false)
    expect(await fs.access(join(root, 'out')).then(() => true, () => false)).toBe(false)
  })

  it('绝对路径条目被拒绝', async () => {
    const root = await tempDir()
    const zip = new AdmZip()
    zip.addFile('evil.jar', Buffer.from('evil'))
    renameEntries(zip, { 'evil.jar': '/abs/evil.jar' })
    const result = await extractZipSafely(zip, join(root, 'out'))
    expect(result.unsafe).toContain('绝对路径')
    expect(result.files).toBe(0)
  })

  it('Windows 保留名条目被拒绝', async () => {
    const root = await tempDir()
    const zip = new AdmZip()
    zip.addFile('CON.txt', Buffer.from('evil'))
    const result = await extractZipSafely(zip, join(root, 'out'))
    expect(result.unsafe).toContain('保留名')
    expect(result.files).toBe(0)
  })

  it('文件与同名目录冲突被拒绝', async () => {
    const root = await tempDir()
    const zip = new AdmZip()
    zip.addFile('mods', Buffer.from('x'))
    zip.addFile('mods/a.jar', Buffer.from('y'))
    const result = await extractZipSafely(zip, join(root, 'out'))
    expect(result.unsafe).toContain('同名目录')
    expect(result.files).toBe(0)
  })
})
