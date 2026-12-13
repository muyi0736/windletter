import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KEY_FILE = 'D:/WindletterOut/curseforge.key'
const CAPABILITY_FILE = 'build/update-capability.json'
const UPDATE_FEED =
  process.env.WINDLETTER_DEFAULT_UPDATE_FEED?.trim() ||
  'https://github.com/muyi0736/windletter/releases/latest/download/latest.json'

let key = process.env.WINDLETTER_CURSEFORGE_API_KEY?.trim() ?? ''
if (!key && existsSync(KEY_FILE)) key = readFileSync(KEY_FILE, 'utf8').trim()
if (!key) {
  console.error('[dist] 缺少 CurseForge API Key：请设置 WINDLETTER_CURSEFORGE_API_KEY 或提供 D:/WindletterOut/curseforge.key')
  process.exit(1)
}

/**
 * asar 完整性校验与增量更新的取舍。
 *
 * `build/update-capability.json` 的 `asarSwap` 是唯一开关：
 * - false（默认）：保留 Electron 内嵌的 asar 完整性校验，安装后 app.asar 被替换会拒绝启动；
 *   客户端看到能力标记也会退回完整包。
 * - true：为了让增量包能换掉 app.asar，必须关掉内嵌校验（`disableAsarIntegrity` + fuse）。
 *
 * electron-builder 的配置 schema 只接受布尔值，`${env.X}` 展开出来是字符串会被直接拒绝，
 * 所以这里按能力生成一份临时配置覆盖 package.json 里的 build 段，而不是在 JSON 里写表达式。
 */
function readAsarSwapCapability() {
  if (!existsSync(CAPABILITY_FILE)) {
    console.error(`[dist] 缺少 ${CAPABILITY_FILE}：没有它无法判断增量更新能力，不能出包`)
    process.exit(1)
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(CAPABILITY_FILE, 'utf8'))
  } catch (error) {
    console.error(`[dist] ${CAPABILITY_FILE} 不是合法 JSON：${error.message}`)
    process.exit(1)
  }
  if (typeof parsed?.asarSwap !== 'boolean') {
    console.error(`[dist] ${CAPABILITY_FILE} 必须显式写出布尔字段 asarSwap`)
    process.exit(1)
  }
  return parsed.asarSwap
}

const asarSwap = readAsarSwapCapability()
const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
const build = {
  ...packageJson.build,
  disableAsarIntegrity: asarSwap,
  electronFuses: {
    ...(packageJson.build?.electronFuses ?? {}),
    enableEmbeddedAsarIntegrityValidation: !asarSwap
  }
}

// 临时配置放在系统临时目录，用完即删；构建失败的现场留给 electron-builder 的日志。
// --config 指向的文件本身就是构建配置，不能再套一层 package.json 的 build 字段。
const scratch = mkdtempSync(join(tmpdir(), 'windletter-dist-'))
const configPath = join(scratch, 'electron-builder.json')
writeFileSync(configPath, `${JSON.stringify(build, null, 2)}\n`, 'utf8')

const env = {
  ...process.env,
  WINDLETTER_CURSEFORGE_API_KEY: key,
  WINDLETTER_DEFAULT_UPDATE_FEED: UPDATE_FEED
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', env, shell: true })
  if (result.status !== 0) {
    rmSync(scratch, { recursive: true, force: true })
    process.exit(result.status ?? 1)
  }
}

console.log('[dist] 已注入 CurseForge Key 与更新源，开始构建')
console.log(
  asarSwap
    ? '[dist] 增量更新已启用：关闭内嵌 asar 完整性校验（update-capability.json 声明 asarSwap=true）'
    : '[dist] 增量更新未启用：保留内嵌 asar 完整性校验，客户端只会下载完整包'
)

run('npm', ['run', 'build'])
run('npx', ['electron-builder', '--config', configPath, '--win', 'nsis', '--publish', 'never'])
rmSync(scratch, { recursive: true, force: true })
console.log('[dist] 完成')
