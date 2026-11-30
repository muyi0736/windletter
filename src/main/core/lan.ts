import dgram from 'node:dgram'
import os from 'node:os'
import type { LanRoom, LanScanResult } from '../../shared/types'

const GROUP = '224.0.2.60'
const PORT = 4445

export function localAddresses(): string[] {
  const list: string[] = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) list.push(entry.address)
    }
  }
  return [...new Set(list)]
}

export async function scanLanRooms(timeoutMs = 2800): Promise<LanScanResult> {
  const rooms = new Map<string, LanRoom>()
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
  return {
    rooms: [...rooms.values()].sort((a, b) => b.lastSeen - a.lastSeen),
    addresses: localAddresses()
  }
}