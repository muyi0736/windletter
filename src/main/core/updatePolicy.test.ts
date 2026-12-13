import { describe, expect, it } from 'vitest'
import {
  asarSwapSupported,
  compareLauncherVersions,
  parseUpdateManifest,
  pickInstallerAsset,
  resolveFeedTarget
} from './updater'

/**
 * 更新链路的“入口校验”：清单、下载地址、版本号、安装包选择。
 * 这些逻辑一旦放宽，远端就能让启动器下载任意文件并执行，所以每条规则都单独钉住。
 */

const MANIFEST_URL = new URL('https://example.com/releases/latest.json')
const SHA = 'a'.repeat(64)
const MB = 1024 * 1024

function manifest(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    app: 'windletter',
    version: '0.60.81',
    url: 'https://example.com/releases/月月月启动器-0.60.81-setup.exe',
    size: 60 * MB,
    sha256: SHA,
    notes: '修复若干问题',
    ...patch
  }
}

function expectReject(raw: unknown, keyword: string): void {
  expect(() => parseUpdateManifest(raw, MANIFEST_URL)).toThrow(keyword)
}

describe('parseUpdateManifest', () => {
  it('接受合法清单并保留展示字段', () => {
    const parsed = parseUpdateManifest(
      manifest({
        pageUrl: 'https://example.com/releases/0.60.81',
        publishedAt: '2026-01-02T03:04:05Z',
        mandatory: true,
        notes: ['- 第一条', '## 第二条', '', '   '],
        mirrors: ['https://mirror.example.com/launcher-setup.exe']
      }),
      MANIFEST_URL
    )
    expect(parsed.version).toBe('0.60.81')
    expect(parsed.size).toBe(60 * MB)
    expect(parsed.sha256).toBe(SHA)
    expect(parsed.pageUrl).toBe('https://example.com/releases/0.60.81')
    expect(parsed.publishedAt).toBe(Date.parse('2026-01-02T03:04:05Z'))
    expect(parsed.mandatory).toBe(true)
    expect(parsed.notes).toEqual(['第一条', '第二条'])
    expect(parsed.urls).toEqual([
      'https://example.com/releases/%E6%9C%88%E6%9C%88%E6%9C%88%E5%90%AF%E5%8A%A8%E5%99%A8-0.60.81-setup.exe',
      'https://mirror.example.com/launcher-setup.exe'
    ])
  })

  it('拒绝未知 schema、别的应用和非对象清单', () => {
    expectReject(manifest({ schema: 2 }), 'schema')
    expectReject(manifest({ app: 'other' }), '不属于')
    expectReject('not json', '格式不正确')
    expectReject([], '格式不正确')
    expectReject(null, '格式不正确')
  })

  it('版本号必须可解析', () => {
    expectReject(manifest({ version: 'latest' }), '版本号')
    expectReject(manifest({ version: '' }), '版本号')
    expectReject(manifest({ version: 0.6 }), '版本号')
    expect(parseUpdateManifest(manifest({ version: 'v0.60.81' }), MANIFEST_URL).version).toBe('v0.60.81')
  })

  it('大小与摘要必须完整，防止“边下边猜”', () => {
    expectReject(manifest({ sha256: undefined }), 'SHA-256')
    expectReject(manifest({ sha256: 'abc' }), 'SHA-256')
    expectReject(manifest({ size: 1024 }), '大小')
    expectReject(manifest({ size: 2 * 1024 * MB + 1 }), '大小')
    expectReject(manifest({ size: 60.5 }), '大小')
    expectReject(manifest({ url: '' }), '下载地址')
  })

  it('安装包地址必须 HTTPS（或本机回环）', () => {
    expectReject(manifest({ url: 'http://example.com/a-setup.exe' }), 'HTTPS')
    expectReject(manifest({ url: 'file:///C:/a-setup.exe' }), '地址')
    expect(
      parseUpdateManifest(manifest({ url: 'http://127.0.0.1:8080/a-setup.exe' }), MANIFEST_URL).urls
    ).toHaveLength(1)
  })

  it('镜像不合法时整份清单拒绝，避免退化成不可信来源', () => {
    expect(() =>
      parseUpdateManifest(manifest({ mirrors: ['http://evil.example.com/a.exe'] }), MANIFEST_URL)
    ).toThrow('HTTPS')
  })

  it('发布页地址不合法只丢字段，不影响安装包', () => {
    const parsed = parseUpdateManifest(manifest({ pageUrl: 'http://evil.example.com/x' }), MANIFEST_URL)
    expect(parsed.pageUrl).toBeNull()
  })

  it('增量包字段不完整时视为没有增量包', () => {
    const parsed = parseUpdateManifest(
      manifest({ incremental: { url: '/diff.zip', size: 2 * MB, sha256: SHA } }),
      MANIFEST_URL
    )
    expect(parsed.incremental).toEqual({
      urls: ['https://example.com/diff.zip'],
      size: 2 * MB,
      sha256: SHA
    })
    expect(parseUpdateManifest(manifest({ incremental: { size: 2 * MB } }), MANIFEST_URL).incremental).toBeNull()
    expect(
      parseUpdateManifest(manifest({ incremental: { url: '/d.zip', size: 10, sha256: SHA } }), MANIFEST_URL)
        .incremental
    ).toBeNull()
  })
})

describe('resolveFeedTarget', () => {
  it('目录地址补 latest.json，仓库地址改走 GitHub API', () => {
    expect(resolveFeedTarget('https://example.com/releases/').jsonUrl.toString()).toBe(
      'https://example.com/releases/latest.json'
    )
    expect(resolveFeedTarget('https://example.com/releases#frag').jsonUrl.toString()).toBe(
      'https://example.com/releases/latest.json'
    )
    const repo = resolveFeedTarget('https://github.com/owner/repo')
    expect(repo.apiUrl?.toString()).toBe('https://api.github.com/repos/owner/repo/releases/latest')
    expect(repo.jsonUrl.toString()).toBe('https://github.com/owner/repo')
  })

  it('空地址与不安全协议直接抛错', () => {
    expect(() => resolveFeedTarget('   ')).toThrow('尚未配置更新源')
    expect(() => resolveFeedTarget('http://example.com/latest.json')).toThrow('HTTPS')
    expect(() => resolveFeedTarget('https://user:pw@example.com/latest.json')).toThrow('账号')
  })
})

describe('compareLauncherVersions', () => {
  it('按数字段比较，越界补齐为 0', () => {
    expect(compareLauncherVersions('0.60.81', '0.60.80')).toBe(1)
    expect(compareLauncherVersions('0.60.81', '0.60.81')).toBe(0)
    expect(compareLauncherVersions('v0.60.81', '0.60.81')).toBe(0)
    expect(compareLauncherVersions('0.61', '0.60.99')).toBe(1)
    expect(compareLauncherVersions('1.0.0', '0.99.99')).toBe(1)
  })

  it('预发布版本低于正式版', () => {
    expect(compareLauncherVersions('0.60.81-beta.2', '0.60.81')).toBe(-1)
    expect(compareLauncherVersions('0.60.81', '0.60.81-beta.2')).toBe(1)
    expect(compareLauncherVersions('0.60.81-beta.10', '0.60.81-beta.9')).toBe(1)
    expect(compareLauncherVersions('0.60.81-beta', '0.60.81-alpha')).toBe(1)
  })

  it('无法解析的版本视为相同，避免误报更新', () => {
    expect(compareLauncherVersions('latest', '0.60.81')).toBe(0)
  })
})

describe('pickInstallerAsset', () => {
  const asset = (name: string): { name: string; size: number } => ({ name, size: 1 })

  it('只挑文件名带本次版本号的 setup.exe', () => {
    const picked = pickInstallerAsset(
      [asset('月月月启动器-0.60.80-setup.exe'), asset('月月月启动器-0.60.81-setup.exe')],
      '0.60.81'
    )
    expect(picked?.name).toBe('月月月启动器-0.60.81-setup.exe')
  })

  it('优先中文名，再退回英文名与通用名', () => {
    expect(
      pickInstallerAsset([asset('Yueyueyue-Launcher-1.2.3-setup.exe'), asset('月月月启动器-1.2.3-setup.exe')], '1.2.3')
        ?.name
    ).toBe('月月月启动器-1.2.3-setup.exe')
    expect(pickInstallerAsset([asset('wind-1.2.3-setup.exe')], '1.2.3')?.name).toBe('wind-1.2.3-setup.exe')
  })

  it('版本对不上或没有 exe 时返回 null，绝不拿历史包顶替', () => {
    expect(pickInstallerAsset([asset('月月月启动器-0.60.80-setup.exe')], '0.60.81')).toBeNull()
    expect(pickInstallerAsset([asset('a.zip'), { name: 3 } as unknown as { name: string }], '1.0.0')).toBeNull()
  })
})

describe('asarSwapSupported', () => {
  const capability = (body: string) => () => body

  it('只有声明 asarSwap 的 Windows 打包安装才支持', () => {
    expect(
      asarSwapSupported({ platform: 'win32', hasAsar: true, readCapability: capability('{"asarSwap":true}') })
    ).toBe(true)
    expect(
      asarSwapSupported({ platform: 'win32', hasAsar: true, readCapability: capability('{"asarSwap":false}') })
    ).toBe(false)
  })

  it('缺能力文件、非 win32、没有 app.asar 时一律回退完整包', () => {
    expect(
      asarSwapSupported({ platform: 'win32', hasAsar: true, readCapability: () => null })
    ).toBe(false)
    expect(asarSwapSupported({ platform: 'win32', hasAsar: true, readCapability: capability('broken') })).toBe(false)
    expect(
      asarSwapSupported({ platform: 'darwin', hasAsar: true, readCapability: capability('{"asarSwap":true}') })
    ).toBe(false)
    expect(
      asarSwapSupported({ platform: 'win32', hasAsar: false, readCapability: capability('{"asarSwap":true}') })
    ).toBe(false)
  })
})
