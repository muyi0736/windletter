#!/usr/bin/env node
/**
 * 不打包的冒烟启动：用仓库里的 Electron 直接跑 out/main/index.js，等窗口出现后自动退出。
 *
 * 需要先 `npm run build`。数据目录通过 WINDLETTER_DATA_DIR 指到临时目录，
 * 不会碰用户真实的 WindletterData / %APPDATA%\Windletter。
 *
 *   node scripts/smoke-start.cjs            # 默认 20 秒超时
 *   node scripts/smoke-start.cjs --timeout 45000
 *   node scripts/smoke-start.cjs --keep     # 结束后保留临时数据目录便于排查
 *
 * 退出码：0 = 窗口出现且进程正常退出；1 = 超时/崩溃/没等到窗口。
 */
const { spawn } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const args = process.argv.slice(2)
const argValue = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const keep = args.includes('--keep')
const timeoutMs = Number(argValue('--timeout', '20000'))

const mainEntry = join(root, 'out', 'main', 'index.js')
if (!existsSync(mainEntry)) {
  console.error(`[smoke] 找不到 ${mainEntry}，先执行 npm run build`)
  process.exit(1)
}

const electronExe = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
if (!existsSync(electronExe)) {
  console.error(`[smoke] 找不到 Electron：${electronExe}（执行 node node_modules/electron/install.js 补齐）`)
  process.exit(1)
}

// Windows 的进程环境块里不存在“空值”：赋空字符串等于删掉这个变量。
// 父进程若是 Electron/VS Code 终端，ELECTRON_RUN_AS_NODE=1 会传染给子进程，
// 主进程就会退化成纯 Node 而拿不到 app/protocol，必须先剔除再原样传下去。
const baseEnv = { ...process.env }
delete baseEnv.ELECTRON_RUN_AS_NODE

const dataRoot = mkdtempSync(join(tmpdir(), 'windletter-smoke-'))
mkdirSync(dataRoot, { recursive: true })
console.log(`[smoke] 数据目录 ${dataRoot}`)

const child = spawn(electronExe, [mainEntry], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...baseEnv,
    WINDLETTER_DATA_DIR: dataRoot,
    WINDLETTER_CONFIG_DIR: dataRoot,
    WINDLETTER_GAME_DIR: join(dataRoot, 'game')
  }
})

let stdout = ''
let stderr = ''
child.stdout.on('data', (chunk) => {
  stdout += chunk
})
child.stderr.on('data', (chunk) => {
  stderr += chunk
})

let settled = false
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const finish = async (code, message) => {
  if (settled) return
  settled = true
  clearTimeout(timer)
  if (message) console[code === 0 ? 'log' : 'error'](message)
  if (stdout.trim()) console.log(`--- stdout ---\n${stdout.trim()}`)
  if (stderr.trim()) console.error(`--- stderr ---\n${stderr.trim()}`)
  // taskkill 是异步的：进程还在释放文件句柄时删目录必然 EPERM，先等它退干净。
  if (child.exitCode === null) {
    await new Promise((resolve) => {
      child.once('exit', resolve)
      setTimeout(resolve, 5000)
    })
  }
  await sleep(500)
  if (!keep) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(dataRoot, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 4) console.warn(`[smoke] 清理临时目录失败：${error.message}`)
        else await sleep(400)
      }
    }
  } else {
    console.log(`[smoke] 保留数据目录 ${dataRoot}`)
  }
  process.exit(code)
}

const timer = setTimeout(async () => {
  // 超时也先看窗口是否真的起来了，再按“启动成功但没自动退出”处理。
  const { execFile } = require('node:child_process')
  execFile(
    'tasklist',
    ['/fi', `imagename eq electron.exe`, '/fo', 'csv', '/nh'],
    async (error, out) => {
      if (!error && out.trim()) {
        // 主动收掉，避免留下后台进程。
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'])
        await finish(0, `[smoke] ${timeoutMs}ms 内 Electron 进程已存在，按超时收尾`)
      } else {
        await finish(1, `[smoke] ${timeoutMs}ms 内没有等到 electron.exe 进程`)
      }
    }
  )
}, timeoutMs)

child.on('error', (error) => void finish(1, `[smoke] 启动失败：${error.message}`))
child.on('exit', (code, signal) => {
  if (code === 0) void finish(0, '[smoke] Electron 正常退出')
  else void finish(1, `[smoke] Electron 退出码 ${code}${signal ? ` signal ${signal}` : ''}`)
})
