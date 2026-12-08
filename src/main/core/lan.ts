import dgram from 'node:dgram'
import net from 'node:net'
import os from 'node:os'
import { randomBytes } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getInstanceGameDir, listInstances } from './instances'
import type { LanRoom, LanScanResult, MultiplayerStunProbe } from '../../shared/types'

const GROUP = '224.0.2.60'
const PORT = 4445
const LOG_TAIL_BYTES = 256 * 1024
const LOCAL_ROOM_MAX_AGE = 12 * 60 * 60 * 1000

export function localAddresses(): string[] {
  const list: string[] = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) list.push(entry.address)
    }
  }
  return [...new Set(list)]
}

function preferredLanAddress(addresses: string[]): string {
  const isPrivate = (value: string): boolean =>
    /^192\.168\./.test(value) ||
    /^10\./.test(value) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(value)
  return addresses.find(isPrivate) ?? addresses[0] ?? '127.0.0.1'
}

function tcpProbe(host: string, port: number, timeoutMs = 900): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    let settled = false
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function readTail(path: string): Promise<string> {
  const info = await stat(path)
  const start = Math.max(0, info.size - LOG_TAIL_BYTES)
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(info.size - start)
    await handle.read(buffer, 0, buffer.length, start)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

async function localRooms(): Promise<LanRoom[]> {
  const instances = await listInstances()
  const names = new Map(instances.map((item) => [item.id, item.name]))
  const addresses = localAddresses()
  const address = preferredLanAddress(addresses)
  const found: LanRoom[] = []
  await Promise.all(
    instances.map(async (instance) => {
      try {
        const gameDir = await getInstanceGameDir(instance.id)
        const logPath = join(gameDir, 'logs', 'latest.log')
        const info = await stat(logPath)
        if (Date.now() - info.mtimeMs > LOCAL_ROOM_MAX_AGE) return
        const text = await readTail(logPath)
        const pattern = /(?:Local game hosted on port|Started serving on) (\d{2,5})/g
        let last: RegExpExecArray | null = null
        for (let match = pattern.exec(text); match; match = pattern.exec(text)) last = match
        if (!last) return
        const after = text.slice(last.index + last[0].length)
        if (/Stopping!|Stopped server|Failed to start the minecraft server/i.test(after)) return
        const port = Number(last[1])
        if (!Number.isInteger(port) || port <= 0 || port > 65535) return
        if (!(await tcpProbe('127.0.0.1', port))) return
        found.push({
          motd: `${names.get(instance.id) ?? instance.name}（本机）`,
          address,
          port,
          lastSeen: Date.now()
        })
      } catch {
        /* 没有日志或实例不可读 */
      }
    })
  )
  return found
}

export async function scanLanRooms(timeoutMs = 2800): Promise<LanScanResult> {
  const rooms = new Map<string, LanRoom>()
  const localPromise = localRooms().catch(() => [] as LanRoom[])
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
  let bound = false
  socket.on('message', (message, rinfo) => {
    const text = message.toString('utf8')
    const motd = /\[MOTD\]([\s\S]*?)\[\/MOTD\]/i.exec(text)?.[1]?.trim()
    const port = Number(/\[AD\](\d+)\[\/AD\]/i.exec(text)?.[1] ?? 0)
    if (!motd || !Number.isInteger(port) || port <= 0 || port > 65535) return
    const key = `${rinfo.address}:${port}`
    rooms.set(key, {
      motd,
      address: rinfo.address,
      port,
      lastSeen: Date.now()
    })
  })
  await new Promise<void>((resolve) => {
    const done = () => {
      if (bound) return
      bound = true
      resolve()
    }
    socket.once('error', done)
    socket.bind(PORT, () => {
      // 多网卡 / VPN 下默认组播接口可能不是游戏实际使用的网卡，
      // 逐个网卡加入，避免「同一台机器开了局域网却扫不到」。
      for (const address of localAddresses()) {
        try {
          socket.addMembership(GROUP, address)
        } catch {
          /* 个别虚拟网卡不支持组播 */
        }
      }
      try {
        socket.addMembership(GROUP)
      } catch {
        /* multicast may be unavailable on some adapters */
      }
      done()
    })
  })
  await new Promise((resolve) => setTimeout(resolve, timeoutMs))
  try {
    socket.close()
  } catch {
    /* already closed */
  }
  const discovered = [...rooms.values()]
  const ports = new Set(discovered.map((room) => room.port))
  for (const room of await localPromise) {
    if (!ports.has(room.port)) {
      discovered.push(room)
      ports.add(room.port)
    }
  }
  return {
    rooms: discovered.sort((a, b) => b.lastSeen - a.lastSeen),
    addresses: localAddresses()
  }
}

interface StunMapped {
  mapped: string
  port: number
}

function parseStunMapped(message: Buffer): StunMapped | null {
  if (message.length < 20 || message.readUInt16BE(0) !== 0x0101) return null
  let offset = 20
  while (offset + 4 <= message.length) {
    const type = message.readUInt16BE(offset)
    const length = message.readUInt16BE(offset + 2)
    const end = offset + 4 + length
    if (end > message.length) break
    if ((type === 0x0020 || type === 0x0001) && length >= 8) {
      const value = message.subarray(offset + 4, end)
      if (value[1] === 1) {
        const mappedPort = value.readUInt16BE(2) ^ (type === 0x0020 ? 0x2112 : 0)
        const ipBytes = Buffer.from(value.subarray(4, 8))
        if (type === 0x0020) {
          const mask = [0x21, 0x12, 0xa4, 0x42]
          for (let index = 0; index < 4; index += 1) ipBytes[index] ^= mask[index]
        }
        return { mapped: `${[...ipBytes].join('.')}:${mappedPort}`, port: mappedPort }
      }
    }
    offset += 4 + length + ((4 - (length % 4)) % 4)
  }
  return null
}

// 两个 STUN 服务器必须复用同一个本地 UDP 端口，映射端口才可比：
// 一致 ≈ 锥形 NAT，变化 ≈ 对称 NAT，只有一个响应则无法判断。
export async function probePublicMapping(timeoutMs = 3500): Promise<MultiplayerStunProbe> {
  const socket = dgram.createSocket('udp4')
  const jobs = [
    { host: 'stun.l.google.com', port: 19302, txid: randomBytes(12) },
    { host: 'stun1.l.google.com', port: 19302, txid: randomBytes(12) },
    { host: 'stun.cloudflare.com', port: 3478, txid: randomBytes(12) }
  ]
  const byTransaction = new Map(jobs.map((job, index) => [job.txid.toString('hex'), index]))
  const results: (StunMapped | null)[] = jobs.map(() => null)
  const errors: (string | undefined)[] = jobs.map(() => undefined)

  const outcome = await new Promise<{ results: (StunMapped | null)[]; errors: (string | undefined)[] }>(
    (resolve) => {
      let settled = false
      let timer: NodeJS.Timeout | null = null
      const finish = (): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        try {
          socket.close()
        } catch {
          /* already closed */
        }
        resolve({ results: [...results], errors: [...errors] })
      }
      socket.on('error', (error) => {
        errors.forEach((value, index) => {
          errors[index] = value ?? error.message
        })
        finish()
      })
      socket.on('message', (message) => {
        if (message.length < 20 || message.readUInt16BE(0) !== 0x0101) return
        const index = byTransaction.get(message.subarray(8, 20).toString('hex'))
        if (index === undefined || results[index]) return
        const mapped = parseStunMapped(message)
        if (!mapped) return
        results[index] = mapped
        if (results.every(Boolean)) finish()
      })
      timer = setTimeout(finish, timeoutMs)
      jobs.forEach((job, index) => {
        const packet = Buffer.alloc(20)
        packet.writeUInt16BE(0x0001, 0)
        packet.writeUInt16BE(0, 2)
        packet.writeUInt32BE(0x2112a442, 4)
        job.txid.copy(packet, 8)
        try {
          socket.send(packet, job.port, job.host, (error) => {
            if (error) errors[index] = errors[index] ?? error.message
          })
        } catch (error) {
          errors[index] =
            errors[index] ?? (error instanceof Error ? error.message : 'STUN 不可用')
        }
      })
    }
  )

  const hits = outcome.results.filter((item): item is StunMapped => item !== null)
  if (hits.length === 0) {
    return {
      ok: false,
      mapped: null,
      mapping: 'unknown',
      error: outcome.errors.find(Boolean) ?? 'UDP 公网映射不可用'
    }
  }
  return {
    ok: true,
    mapped: hits[0].mapped,
    mapping:
      hits.length < 2 ? 'unknown' : hits[0].port === hits[1].port ? 'stable' : 'changes'
  }
}