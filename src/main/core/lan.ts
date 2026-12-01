import dgram from 'node:dgram'
import net from 'node:net'
import os from 'node:os'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getInstanceGameDir, listInstances } from './instances'
import type { LanRoom, LanScanResult } from '../../shared/types'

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