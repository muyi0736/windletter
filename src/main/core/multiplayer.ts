import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs, existsSync } from 'node:fs'
import { join } from 'node:path'
import net from 'node:net'
import AdmZip from 'adm-zip'
import { getCacheDir, getConfigDir } from './config'
import { downloadFile } from './net'
import { localAddresses, probePublicMapping, scanLanRooms } from './lan'
import type {
  MultiplayerConfig,
  MultiplayerDiagnosticCheck,
  MultiplayerDiagnosticView,
  MultiplayerHostResult,
  MultiplayerInvitePayload,
  MultiplayerJoinResult,
  MultiplayerPeerInfo,
  MultiplayerRelayProbe,
  MultiplayerStatus,
  MultiplayerStunProbe
} from '../../shared/types'

/**
 * 月月月联机（跨网络）——基于 EasyTier 的免 TUN 端口转发。
 *
 * 房主：no-tun + tcp-whitelist，让虚拟网可以访问本机游戏端口；
 * 好友：no-tun + port-forward，把 127.0.0.1:<本地端口> 映射到房主的虚拟 IP。
 * 两端都通过同一个共享节点牵线；数据默认 AES-GCM 加密。
 * EasyTier 以独立进程运行（LGPL-3.0，运行时从官方 Release 下载），不链接进本程序。
 */

const ENGINE_VERSION = '2.6.4'
const ZIP_NAME = `easytier-windows-x86_64-v${ENGINE_VERSION}.zip`
const ZIP_SIZE = 32_657_720
const ZIP_SHA256 = '27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84'
const ZIP_URLS = [
  `https://github.com/EasyTier/EasyTier/releases/download/v${ENGINE_VERSION}/${ZIP_NAME}`,
  `https://ghfast.top/https://github.com/EasyTier/EasyTier/releases/download/v${ENGINE_VERSION}/${ZIP_NAME}`,
  `https://gh-proxy.com/https://github.com/EasyTier/EasyTier/releases/download/v${ENGINE_VERSION}/${ZIP_NAME}`
]
const DEFAULT_RELAYS = ['tcp://easytier-us.slarker.me:11010']
const RPC_RANGE = { start: 17_000, end: 19_000 }

interface MultiplayerConfigFile {
  relays: string[]
}

interface Session {
  role: 'host' | 'guest'
  child: ChildProcess
  rpcPort: number
  virtualIp: string
  ownAddress: string
  relay: string[]
  invite: MultiplayerInvitePayload
  localPort: number
  logPath: string
  startedAt: number
  timer: NodeJS.Timeout | null
  stopping: boolean
  seenPeers: Set<string>
}

let sink: ((status: MultiplayerStatus) => void) | null = null
let status: MultiplayerStatus = { phase: 'idle', role: null, peers: [] }
let session: Session | null = null
let configCache: MultiplayerConfigFile | null = null

export function setMultiplayerSink(next: ((status: MultiplayerStatus) => void) | null): void {
  sink = next
}

function publish(patch: Partial<MultiplayerStatus>): void {
  status = { ...status, ...patch }
  sink?.(status)
}

function resetStatus(): void {
  status = { phase: 'idle', role: null, peers: [], startedAt: undefined, detail: undefined }
  sink?.(status)
}

/* ---------- 配置 ---------- */

function configPath(): string {
  return join(getConfigDir(), 'multiplayer.json')
}

function normalizeRelay(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  const withScheme = /^[a-z]+:\/\//i.test(value) ? value : `tcp://${value}`
  if (!/^(tcp|udp|ws|wss):\/\/[^\s/]+:\d{1,5}$/i.test(withScheme)) return null
  return withScheme
}

function normalizeRelays(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    for (const piece of item.split(/[\s,;，；]+/)) {
      const relay = normalizeRelay(piece)
      if (relay && !seen.has(relay)) {
        seen.add(relay)
        out.push(relay)
      }
    }
    if (out.length >= 6) break
  }
  return out.slice(0, 6)
}

async function loadConfig(): Promise<MultiplayerConfigFile> {
  if (configCache) return configCache
  try {
    const raw = JSON.parse(await fs.readFile(configPath(), 'utf8')) as Record<string, unknown>
    const relays = normalizeRelays(raw.relays)
    configCache = { relays: relays.length > 0 ? relays : DEFAULT_RELAYS }
  } catch {
    configCache = { relays: DEFAULT_RELAYS }
  }
  return configCache
}

async function saveConfig(next: MultiplayerConfigFile): Promise<void> {
  configCache = next
  await fs.mkdir(getConfigDir(), { recursive: true }).catch(() => undefined)
  await fs.writeFile(configPath(), JSON.stringify(next, null, 2), 'utf8')
}

export async function getMultiplayerConfig(): Promise<MultiplayerConfig> {
  const config = await loadConfig()
  const engine = await engineInfo()
  return {
    relays: config.relays,
    engineVersion: ENGINE_VERSION,
    engineInstalled: engine.installed
  }
}

export async function setMultiplayerRelays(raw: unknown): Promise<MultiplayerConfig> {
  const relays = normalizeRelays(raw)
  if (relays.length === 0) throw new Error('至少填写一个共享节点，例如 tcp://你的服务器:11010')
  await saveConfig({ relays })
  return getMultiplayerConfig()
}

/* ---------- 引擎 ---------- */

function engineDir(): string {
  return join(getConfigDir(), 'multiplayer', `easytier-${ENGINE_VERSION}`)
}

function corePath(): string {
  return join(engineDir(), 'easytier-core.exe')
}

function cliPath(): string {
  return join(engineDir(), 'easytier-cli.exe')
}

async function engineInfo(): Promise<{ installed: boolean; dir: string }> {
  const dir = engineDir()
  const ok =
    existsSync(corePath()) &&
    existsSync(cliPath()) &&
    existsSync(join(dir, 'Packet.dll')) &&
    existsSync(join(dir, 'version.txt')) &&
    (await fs.readFile(join(dir, 'version.txt'), 'utf8').catch(() => '')).trim() === ENGINE_VERSION
  return { installed: ok, dir }
}

async function ensureEngine(): Promise<{ core: string; cli: string }> {
  if (process.platform !== 'win32') throw new Error('联机引擎目前只支持 Windows')
  const info = await engineInfo()
  if (info.installed) return { core: corePath(), cli: cliPath() }

  publish({ phase: 'preparing', role: status.role ?? null, detail: '正在下载联机引擎（首次约 31 MB）…' })
  const zipPath = join(getCacheDir(), 'multiplayer', ZIP_NAME)
  let valid = false
  try {
    const stat = await fs.stat(zipPath)
    if (stat.size === ZIP_SIZE) {
      valid = (await sha256File(zipPath)) === ZIP_SHA256
    }
  } catch {
    valid = false
  }
  if (!valid) {
    let received = 0
    let lastEmit = 0
    await downloadFile(ZIP_URLS, zipPath, {
      size: ZIP_SIZE,
      multiSource: true,
      onBytes: (bytes) => {
        received += bytes
        const now = Date.now()
        if (now - lastEmit < 220 && received < ZIP_SIZE) return
        lastEmit = now
        const done = Math.min(received, ZIP_SIZE)
        publish({
          phase: 'preparing',
          detail: `正在下载联机引擎 ${(done / 1048576).toFixed(1)} / ${(ZIP_SIZE / 1048576).toFixed(1)} MB`
        })
      }
    })
    const digest = await sha256File(zipPath)
    if (digest !== ZIP_SHA256) {
      await fs.rm(zipPath, { force: true }).catch(() => undefined)
      throw new Error('联机引擎校验失败，请重试')
    }
  }

  publish({ phase: 'preparing', detail: '正在解压联机引擎…' })
  const dir = engineDir()
  await fs.mkdir(dir, { recursive: true })
  const zip = new AdmZip(zipPath)
  const wanted = ['easytier-core.exe', 'easytier-cli.exe', 'Packet.dll', 'WinDivert64.sys', 'wintun.dll']
  for (const name of wanted) {
    const entry = zip
      .getEntries()
      .find(
        (item) =>
          !item.isDirectory && item.entryName.toLowerCase().endsWith(`/${name.toLowerCase()}`)
      )
    if (!entry) {
      if (name === 'easytier-core.exe' || name === 'easytier-cli.exe' || name === 'Packet.dll') {
        throw new Error(`联机引擎压缩包缺少 ${name}`)
      }
      continue
    }
    await fs.writeFile(join(dir, name), entry.getData())
  }
  await fs.writeFile(join(dir, 'version.txt'), ENGINE_VERSION, 'utf8')
  await fs.writeFile(
    join(dir, 'NOTICE.txt'),
    [
      `EasyTier ${ENGINE_VERSION}`,
      '本目录中的 easytier-core.exe / easytier-cli.exe 由 EasyTier 项目提供，',
      '以独立进程方式运行，未链接进月月月启动器。',
      '许可：LGPL-3.0  https://github.com/EasyTier/EasyTier/blob/main/LICENSE',
      '来源：https://github.com/EasyTier/EasyTier/releases',
      ''
    ].join('\n'),
    'utf8'
  )
  if (!existsSync(corePath()) || !existsSync(cliPath())) throw new Error('联机引擎解压失败')
  return { core: corePath(), cli: cliPath() }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  const handle = await fs.open(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let position = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead <= 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

/* ---------- 共享节点 ---------- */

function relayHostPort(relay: string): { host: string; port: number } | null {
  const match = /^[a-z]+:\/\/([^:/]+):(\d{1,5})$/i.exec(relay)
  if (!match) return null
  const port = Number(match[2])
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return { host: match[1], port }
}

function probeOne(relay: string, timeoutMs = 6000): Promise<MultiplayerRelayProbe> {
  return new Promise((resolve) => {
    const target = relayHostPort(relay)
    if (!target) {
      resolve({ address: relay, ok: false, latencyMs: null, error: '地址格式不正确' })
      return
    }
    const started = Date.now()
    const socket = net.connect({ host: target.host, port: target.port })
    let done = false
    const finish = (result: MultiplayerRelayProbe): void => {
      if (done) return
      done = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish({ address: relay, ok: true, latencyMs: Date.now() - started }))
    socket.once('timeout', () =>
      finish({ address: relay, ok: false, latencyMs: null, error: '连接超时' })
    )
    socket.once('error', (error) =>
      finish({ address: relay, ok: false, latencyMs: null, error: error.message })
    )
  })
}

export async function probeMultiplayerRelays(list: unknown): Promise<MultiplayerRelayProbe[]> {
  const relays = normalizeRelays(list)
  if (relays.length === 0) throw new Error('没有可检测的共享节点')
  return Promise.all(relays.map((relay) => probeOne(relay)))
}

export async function diagnoseMultiplayer(): Promise<MultiplayerDiagnosticView> {
  const config = await getMultiplayerConfig()
  const emptyScan = { rooms: [], addresses: localAddresses() }
  const [scan, relays, stun] = await Promise.all([
    scanLanRooms(1800).catch(() => emptyScan),
    probeMultiplayerRelays(config.relays).catch(() => [] as MultiplayerRelayProbe[]),
    probePublicMapping().catch(
      (): MultiplayerStunProbe => ({
        ok: false,
        mapped: null,
        mapping: 'unknown',
        error: '公网映射探测失败'
      })
    )
  ])
  const addresses = scan.addresses.length > 0 ? scan.addresses : localAddresses()
  const usableRelays = relays.filter((relay) => relay.ok)
  const checks: MultiplayerDiagnosticCheck[] = [
    {
      id: 'network',
      label: '本机网络',
      state: addresses.length > 0 ? 'ok' : 'fail',
      detail: addresses.length > 0 ? addresses.join(' · ') : '没有检测到可用的 IPv4 地址'
    },
    {
      id: 'rooms',
      label: '游戏房间',
      state: scan.rooms.length > 0 ? 'ok' : 'warn',
      detail:
        scan.rooms.length > 0
          ? scan.rooms
              .slice(0, 3)
              .map((room) => `${room.motd} · ${room.port}`)
              .join(' / ')
          : '没有发现局域网世界，房主需要先在游戏里「对局域网开放」'
    },
    {
      id: 'relay',
      label: '共享节点',
      state: usableRelays.length > 0 ? 'ok' : 'fail',
      detail:
        relays.length === 0
          ? '没有配置共享节点'
          : usableRelays.length > 0
            ? `${usableRelays.length}/${relays.length} 可用 · ${usableRelays
                .map((relay) => `${relay.address} ${relay.latencyMs ?? '—'}ms`)
                .join(' / ')}`
            : relays.map((relay) => `${relay.address} ${relay.error ?? '不可用'}`).join(' / ')
    },
    {
      id: 'engine',
      label: '联机引擎',
      state: config.engineInstalled ? 'ok' : 'warn',
      detail: config.engineInstalled
        ? `EasyTier ${config.engineVersion} 已安装`
        : `EasyTier ${config.engineVersion} 未安装，首次跨网络联机会自动下载（约 32MB）`
    },
    {
      id: 'nat',
      label: '公网 UDP 映射',
      state: stun.ok ? (stun.mapping === 'changes' ? 'warn' : 'ok') : 'warn',
      detail: stun.ok
        ? stun.mapping === 'stable'
          ? `可用 · ${stun.mapped} · 端口映射稳定`
          : stun.mapping === 'changes'
            ? `可用 · ${stun.mapped} · 端口每次变化（对称 NAT），直连困难`
            : `可用 · ${stun.mapped}`
        : `未取得映射：${stun.error ?? 'UDP 可能被防火墙拦截'}`
    }
  ]
  const tips: string[] = []
  if (scan.rooms.length === 0) {
    tips.push('房主先进入世界 → Esc → 对局域网开放，等 2–3 秒再扫描。')
  }
  if (addresses.length > 1) {
    tips.push('检测到多个 IPv4 网卡（可能包含 VPN/虚拟网卡）；扫描不到时可先临时禁用 VPN。')
  }
  if (usableRelays.length === 0) {
    tips.push('共享节点不可达：检查防火墙，或在「跨网络联机」里换一个节点。')
  }
  if (!config.engineInstalled) {
    tips.push('首次使用跨网络联机会自动下载 EasyTier 联机引擎。')
  }
  if (!stun.ok) {
    tips.push('公网 UDP 探测失败不影响共享节点中继，跨网络联机走 TCP。')
  }
  if (tips.length === 0) {
    tips.push('网络、房间、共享节点和引擎都正常，可以开始联机。')
  }
  return {
    checkedAt: Date.now(),
    addresses,
    rooms: scan.rooms,
    relays,
    stun,
    engineVersion: config.engineVersion,
    engineInstalled: config.engineInstalled,
    checks,
    tips
  }
}

/* ---------- 工具 ---------- */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('无法分配本地端口'))))
    })
  })
}

function virtualIpForGuest(): string {
  const value = randomBytes(1)[0]
  return `10.126.126.${2 + (value % 250)}`
}

function runCli(cli: string, rpcPort: number, args: string[], timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cli,
      ['-p', `127.0.0.1:${rpcPort}`, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim().slice(0, 300)))
          return
        }
        resolve(stdout)
      }
    )
  })
}

async function readPeers(cli: string, rpcPort: number): Promise<MultiplayerPeerInfo[]> {
  const raw = await runCli(cli, rpcPort, ['-o', 'json', 'peer'])
  const parsed = JSON.parse(raw) as Array<Record<string, unknown>>
  const peers: MultiplayerPeerInfo[] = []
  for (const item of parsed) {
    const ipv4 = typeof item.ipv4 === 'string' ? item.ipv4 : ''
    const hostname = typeof item.hostname === 'string' ? item.hostname : ''
    if (!ipv4) continue
    const cost = typeof item.cost === 'string' ? item.cost : ''
    const latency = Number.parseFloat(String(item.lat_ms ?? ''))
    peers.push({
      address: ipv4,
      hostname,
      latencyMs: Number.isFinite(latency) ? Math.round(latency) : null,
      viaRelay: /relay/i.test(cost),
      self: cost.toLowerCase() === 'local'
    })
  }
  return peers
}

function encodeInvite(invite: MultiplayerInvitePayload): string {
  return `YYY2-${Buffer.from(JSON.stringify(invite), 'utf8').toString('base64url')}`
}

function decodeInvite(code: string): MultiplayerInvitePayload {
  const raw = code.trim()
  if (!raw.startsWith('YYY2-')) throw new Error('邀请码格式不正确（应以 YYY2- 开头）')
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(Buffer.from(raw.slice(5), 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
  } catch {
    throw new Error('邀请码无效或已损坏')
  }
  if (parsed.v !== 2) throw new Error('邀请码版本不受支持')
  const host = typeof parsed.host === 'string' ? parsed.host : ''
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) throw new Error('邀请码里的房主地址无效')
  const port = Number(parsed.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('邀请码里的端口无效')
  const network = typeof parsed.network === 'string' ? parsed.network.slice(0, 80) : ''
  const secret = typeof parsed.secret === 'string' ? parsed.secret.slice(0, 120) : ''
  if (!network || !secret) throw new Error('邀请码缺少房间凭据')
  const relays = normalizeRelays(parsed.relays)
  if (relays.length === 0) throw new Error('邀请码缺少共享节点')
  return {
    v: 2,
    motd: typeof parsed.motd === 'string' ? parsed.motd.slice(0, 120) : '月月月联机房间',
    host,
    port,
    network,
    secret,
    relays
  }
}

/* ---------- 会话 ---------- */

function logTail(path: string): void {
  void fs
    .readFile(path, 'utf8')
    .then((text) => {
      const lines = text.trim().split(/\r?\n/).slice(-3).join(' ')
      if (lines) publish({ detail: lines.slice(-180) })
    })
    .catch(() => undefined)
}

async function waitForRpc(cli: string, rpcPort: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await runCli(cli, rpcPort, ['-o', 'json', 'node'], 4000)
      return
    } catch (error) {
      if (Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  }
}

function wireChild(child: ChildProcess, logPath: string, onExit: (code: number | null) => void): void {
  const write = (chunk: Buffer): void => {
    void fs.appendFile(logPath, chunk).catch(() => undefined)
  }
  child.stdout?.on('data', write)
  child.stderr?.on('data', write)
  child.once('exit', (code) => {
    if (session && !session.stopping) onExit(code)
  })
  child.once('error', () => {
    if (session && !session.stopping) onExit(null)
  })
}

function startPolling(cli: string): void {
  if (!session) return
  const current = session
  const tick = async (): Promise<void> => {
    if (!session || session !== current || current.stopping) return
    try {
      const peers = await readPeers(cli, current.rpcPort)
      const others = peers.filter((peer) => !peer.self && peer.address.startsWith('10.126.126.'))
      const guests = current.role === 'host' ? others : []
      const hostOnline =
        current.role === 'guest' && others.some((peer) => peer.address === current.invite.host)
      if (current.role === 'host') {
        publish({
          phase: guests.length > 0 ? 'peers' : 'waiting',
          peers: guests,
          detail:
            guests.length > 0
              ? `已加入 ${guests.length} 位好友，正在由共享节点/直连转发`
              : '房间已就绪，等待好友加入'
        })
      } else if (hostOnline && status.phase === 'connecting') {
        publish({
          phase: 'ready',
          peers: others.filter((peer) => peer.address === current.invite.host),
          detail: '已连上房主，正在进入世界'
        })
      }
    } catch {
      /* RPC 偶尔忙，下一轮再试 */
    }
  }
  void tick()
  session.timer = setInterval(() => void tick(), 3000)
}

async function stopCurrent(): Promise<void> {
  const current = session
  session = null
  if (!current) return
  current.stopping = true
  if (current.timer) clearInterval(current.timer)
  current.timer = null
  const exited = new Promise<void>((resolve) => {
    if (current.child.exitCode != null || current.child.killed) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, 1200)
    current.child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
  try {
    current.child.kill()
  } catch {
    /* ignore */
  }
  await exited
}

export async function stopMultiplayer(): Promise<MultiplayerStatus> {
  await stopCurrent()
  resetStatus()
  return status
}

export function getMultiplayerStatus(): MultiplayerStatus {
  return status
}

export async function startMultiplayerHost(input: {
  port: number
  motd?: string
}): Promise<MultiplayerHostResult> {
  const port = Number(input.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('游戏端口无效')
  await stopCurrent()
  resetStatus()
  publish({ phase: 'preparing', role: 'host', detail: '正在检查共享节点…' })

  const config = await loadConfig()
  const probes = await Promise.all(config.relays.map((relay) => probeOne(relay)))
  const usable = probes.filter((probe) => probe.ok)
  if (usable.length === 0) {
    const first = probes[0]
    publish({ phase: 'error', role: 'host', detail: first ? `共享节点不可用：${first.error ?? '连接失败'}` : '没有可用的共享节点' })
    throw new Error('共享节点不可用，请在下方更换或自建共享节点')
  }

  const { core, cli } = await ensureEngine()
  const network = `yyy-${randomBytes(6).toString('hex')}`
  const secret = randomBytes(18).toString('base64url')
  const virtualIp = '10.126.126.1'
  const rpcPort = await freePort()
  let listenPort = await freePort()
  if (listenPort === rpcPort) listenPort = await freePort()
  const logPath = join(getConfigDir(), 'multiplayer', 'logs', `host-${Date.now()}.log`)
  await fs.mkdir(join(getConfigDir(), 'multiplayer', 'logs'), { recursive: true }).catch(() => undefined)

  const args = [
    '--instance-name',
    'yyy-host',
    '--network-name',
    network,
    '--network-secret',
    secret,
    '--ipv4',
    virtualIp,
    '--no-tun',
    '-l',
    `tcp:${listenPort}`,
    '-l',
    `udp:${listenPort}`,
    '--tcp-whitelist',
    String(port),
    '--rpc-portal',
    `127.0.0.1:${rpcPort}`,
    ...usable.flatMap((probe) => ['-p', probe.address])
  ]
  const child = spawn(core, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  session = {
    role: 'host',
    child,
    rpcPort,
    virtualIp,
    ownAddress: virtualIp,
    relay: usable.map((probe) => probe.address),
    invite: {
      v: 2,
      motd: (input.motd ?? '月月月联机房间').slice(0, 60) || '月月月联机房间',
      host: virtualIp,
      port,
      network,
      secret,
      relays: usable.map((probe) => probe.address)
    },
    localPort: port,
    logPath,
    startedAt: Date.now(),
    timer: null,
    stopping: false,
    seenPeers: new Set()
  }
  wireChild(child, logPath, (code) => {
    if (session?.timer) clearInterval(session.timer)
    publish({ phase: 'error', role: 'host', detail: `联机引擎已退出（${code ?? '未知'}）` })
    logTail(logPath)
    session = null
  })

  publish({ phase: 'preparing', role: 'host', detail: '正在启动联机引擎…' })
  try {
    await waitForRpc(cli, rpcPort, 25_000)
  } catch (error) {
    await stopCurrent()
    publish({ phase: 'error', role: 'host', detail: cleanMessage(error) })
    throw new Error(`联机引擎启动失败：${cleanMessage(error)}`)
  }

  const active = session
  if (!active) throw new Error('联机引擎启动失败')
  const code = encodeInvite(active.invite)
  const invite = active.invite
  publish({
    phase: 'waiting',
    role: 'host',
    peers: [],
    startedAt: active.startedAt,
    detail: '房间已就绪，等待好友加入',
    localPort: port,
    inviteCode: code
  })
  startPolling(cli)
  return { code, invite, status }
}

export async function joinMultiplayer(input: { code: string }): Promise<MultiplayerJoinResult> {
  const invite = decodeInvite(String(input.code ?? ''))
  await stopCurrent()
  resetStatus()
  publish({ phase: 'preparing', role: 'guest', detail: '正在检查共享节点…' })

  const probes = await Promise.all(invite.relays.map((relay) => probeOne(relay)))
  const usable = probes.filter((probe) => probe.ok)
  if (usable.length === 0) {
    const first = probes[0]
    publish({ phase: 'error', role: 'guest', detail: first ? `共享节点不可用：${first.error ?? '连接失败'}` : '共享节点不可用' })
    throw new Error('共享节点不可用，请让房主检查联机设置')
  }

  const { core, cli } = await ensureEngine()
  const localPort = await freePort()
  const virtualIp = virtualIpForGuest()
  const rpcPort = await freePort()
  let listenPort = await freePort()
  if (listenPort === rpcPort) listenPort = await freePort()
  const logPath = join(getConfigDir(), 'multiplayer', 'logs', `guest-${Date.now()}.log`)
  await fs.mkdir(join(getConfigDir(), 'multiplayer', 'logs'), { recursive: true }).catch(() => undefined)

  const args = [
    '--instance-name',
    'yyy-guest',
    '--network-name',
    invite.network,
    '--network-secret',
    invite.secret,
    '--ipv4',
    virtualIp,
    '--no-tun',
    '-l',
    `tcp:${listenPort}`,
    '-l',
    `udp:${listenPort}`,
    '--rpc-portal',
    `127.0.0.1:${rpcPort}`,
    '--port-forward',
    `tcp://127.0.0.1:${localPort}/${invite.host}:${invite.port}`,
    ...usable.flatMap((probe) => ['-p', probe.address])
  ]
  const child = spawn(core, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  session = {
    role: 'guest',
    child,
    rpcPort,
    virtualIp,
    ownAddress: virtualIp,
    relay: usable.map((probe) => probe.address),
    invite,
    localPort,
    logPath,
    startedAt: Date.now(),
    timer: null,
    stopping: false,
    seenPeers: new Set()
  }
  wireChild(child, logPath, (code) => {
    if (session?.timer) clearInterval(session.timer)
    publish({ phase: 'error', role: 'guest', detail: `联机引擎已退出（${code ?? '未知'}）` })
    logTail(logPath)
    session = null
  })

  publish({ phase: 'connecting', role: 'guest', detail: '正在连接房主…', localPort })
  try {
    await waitForRpc(cli, rpcPort, 25_000)
  } catch (error) {
    await stopCurrent()
    publish({ phase: 'error', role: 'guest', detail: cleanMessage(error) })
    throw new Error(`联机引擎启动失败：${cleanMessage(error)}`)
  }

  const deadline = Date.now() + 45_000
  let online = false
  while (Date.now() < deadline) {
    try {
      const peers = await readPeers(cli, rpcPort)
      if (peers.some((peer) => !peer.self && peer.address === invite.host)) {
        online = true
        break
      }
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  if (!online) {
    await stopCurrent()
    publish({ phase: 'error', role: 'guest', detail: '连接超时：房主可能已离开房间，或共享节点不可达' })
    throw new Error('连接超时：房主可能已离开房间，或共享节点不可达')
  }

  const ready = await waitForTunnel(localPort, 20_000)
  if (!ready) {
    await stopCurrent()
    publish({ phase: 'error', role: 'guest', detail: '端口隧道未建立，请重试' })
    throw new Error('端口隧道未建立，请重试')
  }

  const active = session
  if (!active) throw new Error('联机引擎已退出')
  publish({
    phase: 'ready',
    role: 'guest',
    peers: [{ address: invite.host, hostname: '房主', latencyMs: null, viaRelay: false, self: false }],
    detail: `已连上「${invite.motd}」，进入后请保持启动器运行`,
    localPort,
    startedAt: active.startedAt
  })
  startPolling(cli)
  return { localPort, invite }
}

function waitForTunnel(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs
    const attempt = (): void => {
      const socket = net.connect({ host: '127.0.0.1', port })
      let settled = false
      const done = (ok: boolean): void => {
        if (settled) return
        settled = true
        socket.destroy()
        if (ok) resolve(true)
        else if (Date.now() > deadline) resolve(false)
        else setTimeout(attempt, 900)
      }
      socket.setTimeout(1800)
      socket.once('connect', () => done(true))
      socket.once('timeout', () => done(false))
      socket.once('error', () => done(false))
    }
    attempt()
  })
}

function cleanMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\s+/g, ' ').trim().slice(0, 240)
}