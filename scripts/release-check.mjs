#!/usr/bin/env node
/**
 * 发布前一致性检查。默认只检查文档与版本；加 --release 时额外要求工作区干净、
 * 安装包和 latest.json 已存在。任何失败都会返回非零退出码，CI/本地都能直接拦住。
 *
 *   node scripts/release-check.mjs
 *   node scripts/release-check.mjs --release
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'

const releaseMode = process.argv.includes('--release')
const failures = []
const warnings = []

function read(path) {
  return readFileSync(path, 'utf8')
}

function check(label, ok, detail) {
  if (ok) {
    console.log(`  ✓ ${label}`)
  } else {
    failures.push(`${label}${detail ? `：${detail}` : ''}`)
    console.log(`  ✗ ${label}${detail ? `：${detail}` : ''}`)
  }
}

const pkg = JSON.parse(read('package.json'))
const version = pkg.version
const readme = read('README.md')
const changelog = read('docs/CHANGELOG.md')
const notes = read('build/update-notes.txt')

console.log(`\n[release-check] package version = ${version}\n`)

const readmeVersion = (readme.match(/v(\d+\.\d+\.\d+)/) || [])[1]
check('README 版本徽标与 package.json 一致', readmeVersion === version, `README=${readmeVersion ?? '未找到'}`)

const changelogVersion = (changelog.match(/当前项目版本\s*([0-9]+\.[0-9]+\.[0-9]+)/) || [])[1]
check('CHANGELOG 当前版本与 package.json 一致', changelogVersion === version, `CHANGELOG=${changelogVersion ?? '未找到'}`)

const notesVersion = (notes.match(/本次更新（\s*([0-9]+\.[0-9]+\.[0-9]+)\s*）/) || [])[1]
check('update-notes 版本与 package.json 一致', notesVersion === version, `notes=${notesVersion ?? '未找到'}`)

const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split(/\r?\n/)
  .filter(Boolean)
const forbidden = tracked.filter((path) =>
  /(^|\/)(config\.json|ai\.json|accounts\.json)$/.test(path) ||
  /(^|\/)(release|out|_scratch)\//.test(path) ||
  /\.(pem|p12|pfx|key)$/i.test(path) ||
  /\.secret\./i.test(path)
)
check('没有把配置/密钥/构建产物纳入版本库', forbidden.length === 0, forbidden.slice(0, 5).join(', '))

if (releaseMode) {
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
  check('工作区干净（--release）', dirty.length === 0, dirty ? '存在未提交改动' : '')

  const installer = `release/月月月启动器-${version}-setup.exe`
  const manifestPath = 'release/latest.json'
  check('安装包存在', existsSync(installer), installer)
  check('latest.json 存在', existsSync(manifestPath), manifestPath)

  if (existsSync(installer) && existsSync(manifestPath)) {
    const digest = createHash('sha256').update(readFileSync(installer)).digest('hex')
    const installerSize = statSync(installer).size
    const manifest = JSON.parse(read(manifestPath))
    const declared = manifest?.sha256 || manifest?.installer?.sha256 || ''
    check('latest.json 的 SHA-256 与安装包一致', declared === digest, declared ? `清单=${declared.slice(0, 12)}… 实际=${digest.slice(0, 12)}…` : '清单缺少 sha256')
    // 清单版本/大小不匹配时，客户端会拒绝这份更新或提示错误版本，和哈希一样必须拦住。
    check(
      'latest.json 的 version 与 package.json 一致',
      manifest?.version === version,
      `清单=${manifest?.version ?? '未找到'}`
    )
    const declaredSize = manifest?.size ?? manifest?.installer?.size
    check(
      'latest.json 的 size 与安装包一致',
      declaredSize === installerSize,
      declaredSize == null ? '清单缺少 size' : `清单=${declaredSize} 实际=${installerSize}`
    )
    const declaredUrl = String(manifest?.url ?? manifest?.installer?.url ?? '')
    check(
      'latest.json 的下载地址指向本版本',
      declaredUrl.includes(encodeURIComponent(version)) || declaredUrl.includes(version),
      declaredUrl || '清单缺少 url'
    )
    const incremental = `release/incremental-${version}.zip`
    const incrementalDeclared = Boolean(manifest?.incremental)
    if (existsSync(incremental)) {
      const incDigest = createHash('sha256').update(readFileSync(incremental)).digest('hex')
      const incDeclared = manifest?.incremental?.sha256 || ''
      check('增量包 SHA-256 与 latest.json 一致', incDeclared === incDigest, incDeclared ? `清单=${incDeclared.slice(0, 12)}… 实际=${incDigest.slice(0, 12)}…` : '清单缺少 incremental.sha256')
    } else if (incrementalDeclared) {
      // 清单声明了增量包却没有文件：发布会 404，客户端会反复尝试失败。
      failures.push('latest.json 声明了 incremental，但增量包文件不存在')
      console.log('  ✗ latest.json 声明了 incremental，但增量包文件不存在')
    } else {
      warnings.push('未找到增量包；如果本次发布不提供增量更新，可忽略。')
    }
  }
}

for (const warning of warnings) console.log(`  ! ${warning}`)
if (failures.length > 0) {
  console.error(`\n[release-check] ${failures.length} 项失败：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exitCode = 1
} else {
  console.log('\n[release-check] 通过。')
}
