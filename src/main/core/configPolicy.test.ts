import { describe, expect, it } from 'vitest'
import { defaultSettings, sanitizeSettingsInput, sealAccountTokens } from './config'
import type { LauncherSettings, StoredAccount } from '../../shared/types'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// 默认目录来自 Electron app.getPath；这里固定成临时目录，测试不碰真实用户数据。
process.env.WINDLETTER_CONFIG_DIR ??= join(tmpdir(), 'windletter-configPolicy-test')

/**
  * 手改 config.json 是启动器最常见的“用户数据损坏”来源：
  * 一次类型错误的字段不应该让启动器崩掉，也不应该把非法值原样带进系统（例如任意命令、任意路径）。
  */

const base: LauncherSettings = {
  ...defaultSettings(),
  gameDir: 'D:/game',
  localPackFolders: ['D:/packs'],
  versionFolders: ['D:/minecraft'],
  javaPath: 'C:/java/bin/javaw.exe',
  extraJvmArgs: '-Xmx4G'
}
const defaults = defaultSettings()

describe('sanitizeSettingsInput', () => {
  it('非对象输入按“什么都没填”处理，保留基准值', () => {
    for (const raw of [null, undefined, 'x', 42, [], true]) {
      const result = sanitizeSettingsInput(raw, base)
      // 路径会被 resolve 成平台形式，其余字段必须和基准值完全一致
      expect({ ...result, localPackFolders: base.localPackFolders, versionFolders: base.versionFolders }).toEqual(base)
      expect(result.localPackFolders).toEqual([resolve('D:/packs')])
    }
  })

  it('未知字段不会进入结果，缺字段回落到基准值', () => {
    const result = sanitizeSettingsInput({ theme: 'light', neverSeenField: 1 }, base)
    expect(result.theme).toBe('light')
    expect(result.maxMemoryMb).toBe(base.maxMemoryMb)
    expect(Object.keys(result).sort()).toEqual(Object.keys(defaults).sort())
    expect(result).not.toHaveProperty('neverSeenField')
  })

  it('内存、窗口尺寸被夹到合法区间', () => {
    expect(sanitizeSettingsInput({ maxMemoryMb: 1 }, base).maxMemoryMb).toBe(512)
    expect(sanitizeSettingsInput({ maxMemoryMb: 10_000_000 }, base).maxMemoryMb).toBe(32768)
    expect(sanitizeSettingsInput({ windowWidth: 10 }, base).windowWidth).toBe(320)
    expect(sanitizeSettingsInput({ windowWidth: 'abc' }, base).windowWidth).toBe(base.windowWidth)
  })

  it('版本目录只保留绝对路径并去重', () => {
    const result = sanitizeSettingsInput(
      { versionFolders: ['D:/a', 'D:/a', 'relative/path', 'D:/b', 3, null, ''] },
      base
    )
    expect(result.versionFolders.map((folder) => folder.replace(/\\/g, '/').toLowerCase())).toEqual([
      'd:/a',
      'd:/b'
    ])
  })

  it('数组字段被写成字符串或对象时回落到基准值，而不是抛错', () => {
    expect(sanitizeSettingsInput({ versionFolders: 'D:/a' }, base).versionFolders).toEqual(base.versionFolders)
    expect(sanitizeSettingsInput({ localPackFolders: {} }, base).localPackFolders).toEqual(base.localPackFolders)
    expect(sanitizeSettingsInput({ backgroundImages: 'custom-a.png' }, base).backgroundImages).toEqual(
      base.backgroundImages
    )
  })

  it('背景图只接受受控文件名，防止写入任意路径', () => {
    expect(sanitizeSettingsInput({ backgroundImages: ['custom-abc123.png'] }, base).backgroundImages).toEqual([
      'custom-abc123.png'
    ])
    expect(
      sanitizeSettingsInput({ backgroundImages: ['../../etc/passwd', 'custom-x.exe'] }, base).backgroundImages
    ).toEqual([])
    // 旧版本字段 backgroundImage（单张）会被迁移进新数组
    expect(
      sanitizeSettingsInput({ backgroundImage: 'custom-legacy.jpg' } as unknown as Partial<LauncherSettings>, base)
        .backgroundImages
    ).toEqual(['custom-legacy.jpg'])
  })

})

const accounts: StoredAccount[] = [
  { id: 'a', name: '玩家', uuid: 'u', type: 'offline', accessToken: 'plain-token', addedAt: 1 },
  { id: 'b', name: '微软', uuid: 'u2', type: 'microsoft', accessToken: '', refreshToken: 'refresh-token', addedAt: 2 }
]

describe('sealAccountTokens', () => {
  it('把明文 token 交给加密函数后再落盘', () => {
    const sealed = sealAccountTokens(accounts, (value) => `enc:${value}`)
    expect(sealed[0].accessToken).toBe('enc:plain-token')
    expect(sealed[1].refreshToken).toBe('enc:refresh-token')
  })

  it('不修改传入的数组（persist 持有内存里已解密的账号）', () => {
    sealAccountTokens(accounts, (value) => `enc:${value}`)
    expect(accounts[0].accessToken).toBe('plain-token')
    expect(accounts[1].refreshToken).toBe('refresh-token')
  })

  it('没有 token 的账号不会被塞进空字符串', () => {
    const sealed = sealAccountTokens(
      [{ id: 'c', name: '游客', uuid: 'u3', type: 'offline', accessToken: '', addedAt: 3 }],
      (value) => `enc:${value}`
    )
    expect(sealed[0].accessToken).toBe('')
    expect(sealed[0].refreshToken).toBeUndefined()
  })
})
