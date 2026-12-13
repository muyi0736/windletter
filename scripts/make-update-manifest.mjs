#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import AdmZip from 'adm-zip'

/**
 * 从 app.asar 的 package.json 读取版本；读不到返回 null（由调用方决定如何处理）。
 *
 * asar 不是 ZIP（前缀是 pickle 头 + JSON 索引），用 AdmZip 读必然失败，
 * 所以这里按格式手工解析：16 字节前缀里 offset 12 是 JSON 长度，其后是索引与正文。
 */
async function readAsarVersion(asarPath) {
  try {
    const buffer = await readFile(asarPath)
    if (buffer.length < 20) return null
    const jsonSize = buffer.readUInt32LE(12)
    if (jsonSize <= 0 || 16 + jsonSize > buffer.length) return null
    const header = JSON.parse(buffer.subarray(16, 16 + jsonSize).toString('utf8'))
    const file = header?.files?.['package.json']
    if (!file) return null
    if (typeof file.content === 'string') {
      return typeof JSON.parse(file.content)?.version === 'string' ? JSON.parse(file.content).version : null
    }
    // offset 是相对头部之后的数据区绝对偏移；对末尾几字节是否被改写不敏感，
    // 因此多取一段再按大括号边界收口，避免 size 与实际正文差几个字节时解析失败。
    const base = 16 + jsonSize
    const start = base + Number(file.offset ?? 0)
    const end = Math.min(buffer.length, start + Number(file.size ?? 0) + 64)
    const text = buffer.subarray(start, end).toString('utf8')
    const begin = text.indexOf('{')
    const close = text.lastIndexOf('}')
    if (begin < 0 || close <= begin) return null
    const parsed = JSON.parse(text.slice(begin, close + 1))
    return typeof parsed.version === 'string' ? parsed.version : null
  } catch {
    return null
  }
}

function usage() {
  console.log(`用法：
  node scripts/make-update-manifest.mjs <安装包.exe> [选项]

选项：
  --version <版本>       默认读取 package.json 的 version
  --base <地址>          安装包所在目录（https://host/path/）；省略时写相对文件名
  --notes-file <文件>    每行一条更新说明
  --notes "一|二"        直接提供更新说明，用 | 分隔
  --page-url <地址>      发布页地址
  --mirror <地址>        安装包备用下载地址，可重复
  --mandatory            标记为重要更新
  --no-incremental       不生成增量包（默认从 release/win-unpacked 打包 app.asar）
  --unpacked <目录>      win-unpacked 目录，默认 release/win-unpacked
  --out <文件>           默认与安装包同目录的 latest.json
`)
}

const args = process.argv.slice(2)
if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  usage()
  process.exit(args.length === 0 ? 1 : 0)
}

const installer = resolve(args[0])
let version = JSON.parse(await readFile(resolve('package.json'), 'utf8')).version
let base = ''
let notesFile = ''
let notesInline = ''
let pageUrl = ''
let mandatory = false
let out = ''
let noIncremental = false
let unpacked = resolve('release/win-unpacked')
const mirrors = []

for (let index = 1; index < args.length; index += 1) {
  const arg = args[index]
  if (arg === '--version') version = args[++index] ?? version
  else if (arg === '--base') base = args[++index] ?? ''
  else if (arg === '--notes-file') notesFile = args[++index] ?? ''
  else if (arg === '--notes') notesInline = args[++index] ?? ''
  else if (arg === '--page-url') pageUrl = args[++index] ?? ''
  else if (arg === '--mirror') mirrors.push(args[++index] ?? '')
  else if (arg === '--mandatory') mandatory = true
  else if (arg === '--no-incremental') noIncremental = true
  else if (arg === '--unpacked') unpacked = resolve(args[++index] ?? unpacked)
  else if (arg === '--out') out = args[++index] ?? ''
  else {
    console.error(`未知参数：${arg}`)
    usage()
    process.exit(1)
  }
}

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`版本号无效：${version}`)
  process.exit(1)
}
const info = await stat(installer).catch(() => null)
if (!info || !info.isFile()) {
  console.error(`找不到安装包：${installer}`)
  process.exit(1)
}
if (!/\.exe$/i.test(installer)) {
  console.error('安装包必须是 Windows .exe')
  process.exit(1)
}

const hash = createHash('sha256')
await new Promise((resolveHash, reject) => {
  const stream = createReadStream(installer)
  stream.on('error', reject)
  stream.on('data', (chunk) => hash.update(chunk))
  stream.on('end', resolveHash)
})
const sha256 = hash.digest('hex')

let url = basename(installer)
if (base.trim()) {
  let parsed
  try {
    parsed = new URL(base.trim().endsWith('/') ? base.trim() : `${base.trim()}/`)
  } catch {
    console.error(`--base 不是有效网址：${base}`)
    process.exit(1)
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    console.error('--base 只支持 http/https')
    process.exit(1)
  }
  url = new URL(encodeURIComponent(basename(installer)), parsed).toString()
}

const mirrorUrls = []
for (const raw of mirrors) {
  const value = raw.trim()
  if (!value) continue
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    console.error(`--mirror 不是有效网址：${value}`)
    process.exit(1)
  }
  if (parsed.protocol !== 'https:') {
    console.error('--mirror 只支持 https')
    process.exit(1)
  }
  const normalized = parsed.toString()
  if (normalized !== url && !mirrorUrls.includes(normalized)) mirrorUrls.push(normalized)
}

const notes = []
const pushNote = (line) => {
  const text = line.trim().replace(/^[-*]\s+/, '')
  if (text) notes.push(text.slice(0, 600))
}
if (notesFile) {
  const content = await readFile(resolve(notesFile), 'utf8').catch(() => null)
  if (content == null) {
    console.error(`找不到说明文件：${notesFile}`)
    process.exit(1)
  }
  for (const line of content.split(/\r?\n/)) pushNote(line)
}
for (const line of notesInline.split('|')) pushNote(line)

const manifest = {
  schema: 1,
  app: 'windletter',
  version,
  publishedAt: new Date().toISOString(),
  url,
  size: info.size,
  sha256,
  notes: notes.slice(0, 20),
  ...(pageUrl.trim() ? { pageUrl: pageUrl.trim() } : {}),
  ...(mirrorUrls.length ? { mirrors: mirrorUrls } : {}),
  ...(mandatory ? { mandatory: true } : {})
}

// 增量包：只带应用文件（app.asar + 时长监视器），老版本覆盖安装后可跳过整包下载。
let incrementalInfo = null
if (!noIncremental) {
  const asarPath = join(unpacked, 'resources', 'app.asar')
  const asarStat = await stat(asarPath).catch(() => null)
  if (asarStat?.isFile()) {
    // 增量包必须和安装包来自同一次构建。安装包与 win-unpacked 各自有产物时间，
    // 取错目录（上一次构建的 win-unpacked、或手动替换过的安装包）会得到“能装上但版本不对”的坏增量包：
    // 客户端启动的 exe 是旧版，用户会看到更新提示反复出现。
    const unpackedExe = await stat(join(unpacked, `月月月启动器.exe`)).catch(() => null)
    const unpackedTime = unpackedExe?.mtimeMs ?? asarStat.mtimeMs
    const skewMs = Math.abs(unpackedTime - info.mtimeMs)
    if (skewMs > 30 * 60 * 1000) {
      console.error(
        `[incremental] win-unpacked 与安装包不是同一批构建（相差 ${Math.round(skewMs / 60000)} 分钟）。\n` +
          `  安装包：${installer}\n  win-unpacked：${unpacked}\n` +
          `  请重新执行发布会重新生成两者，或加 --no-incremental 只发布完整包。`
      )
      process.exit(1)
    }
    const asarVersion = await readAsarVersion(asarPath)
    if (asarVersion !== version) {
      console.error(
        `[incremental] app.asar 里的版本是 ${asarVersion ?? '未知'}，与要发布的 ${version} 不一致。\n` +
          `  ${asarPath}\n  请重新构建（npm run dist）后再生成清单。`
      )
      process.exit(1)
    }
    const zipPath = resolve(dirname(installer), `incremental-${version}.zip`)
    const zip = new AdmZip()
    zip.addLocalFile(asarPath)
    const watchPath = join(unpacked, 'resources', 'playtime-watch.exe')
    if (await stat(watchPath).then((s) => s.isFile()).catch(() => false)) {
      zip.addLocalFile(watchPath)
    }
    zip.writeZip(zipPath)
    const zipStat = await stat(zipPath)
    const zipHash = createHash('sha256')
    await new Promise((resolveHash, reject) => {
      const stream = createReadStream(zipPath)
      stream.on('error', reject)
      stream.on('data', (chunk) => zipHash.update(chunk))
      stream.on('end', resolveHash)
    })
    let incUrl = basename(zipPath)
    if (base.trim()) {
      incUrl = new URL(encodeURIComponent(basename(zipPath)), base.trim().endsWith('/') ? base.trim() : `${base.trim()}/`).toString()
    }
    manifest.incremental = {
      kind: 'asar-swap',
      url: incUrl,
      size: zipStat.size,
      sha256: zipHash.digest('hex')
    }
    incrementalInfo = { zipPath, size: zipStat.size }
  } else {
    // 不能静默跳过：客户端只要看到清单里没有 incremental 就会把用户导去整包下载，
    // 而发布方以为“已经发了补丁”。缺增量包一律中止，让发布当场失败。
    console.error(
      `[incremental] 未找到 ${asarPath}，无法生成增量包。\n` +
        `  请先执行 npm run dist 生成 win-unpacked，或用 --unpacked 指定正确目录。\n` +
        `  确实要只发完整包时，显式加 --no-incremental（清单里就不会出现 incremental 字段）。`
    )
    process.exit(1)
  }
}

const target = out ? resolve(out) : resolve(dirname(installer), 'latest.json')
await writeFile(target, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log(`已生成 ${target}`)
console.log(`版本 ${version} · ${info.size} 字节 · SHA-256 ${sha256}`)
console.log(`下载地址 ${url}`)
if (incrementalInfo) {
  console.log(`增量包 ${incrementalInfo.zipPath} · ${incrementalInfo.size} 字节（完整包的 ${Math.round((incrementalInfo.size / info.size) * 100)}%）`)
}
if (mirrorUrls.length) console.log(`备用地址 ${mirrorUrls.join(' , ')}`)
console.log('把安装包、增量包（如有）与 latest.json 一起上传到同一目录后，在启动器“更多 → 启动器更新”填写 latest.json 地址。')
