import { useEffect, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Copy,
  Globe2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Users,
  Wifi,
  WifiOff
} from 'lucide-react'
import type {
  LanRoom,
  MultiplayerConfig,
  MultiplayerDiagnosticView,
  MultiplayerRelayProbe,
  MultiplayerStatus,
  ServerPlayerSample,
  ServerStatus,
  ServerView
} from '@shared/types'
import { useLauncher } from '../store'
import { cleanError, loaderLabel } from '../lib/format'
import { copyText } from '../lib/clipboard'
import { ConfirmDialog, EmptyState, IconButton, Spinner } from '../components/ui'
import { ServerFavicon } from '../components/ServerFavicon'
import { ServerModal } from '../components/ServerModal'
import { ServerMotd } from '../components/ServerMotd'
import { PlayerAvatar } from '../components/visuals'

const REFRESH_INTERVAL = 60_000
const LAST_LAN_KEY = 'windletter.lan.last-rooms'

function readLastLan(): { rooms: LanRoom[]; at: number } | null {
  try {
    const raw = localStorage.getItem(LAST_LAN_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { rooms?: unknown; at?: unknown }
    if (!Array.isArray(parsed.rooms) || typeof parsed.at !== 'number') return null
    const rooms = parsed.rooms.filter(
      (room): room is LanRoom =>
        Boolean(room) &&
        typeof (room as LanRoom).address === 'string' &&
        typeof (room as LanRoom).port === 'number' &&
        typeof (room as LanRoom).motd === 'string'
    )
    return rooms.length > 0 ? { rooms, at: parsed.at } : null
  } catch {
    return null
  }
}

function saveLastLan(rooms: LanRoom[]): void {
  try {
    if (rooms.length === 0) {
      localStorage.removeItem(LAST_LAN_KEY)
      return
    }
    localStorage.setItem(LAST_LAN_KEY, JSON.stringify({ rooms, at: Date.now() }))
  } catch {
    /* 本地存储不可用时忽略 */
  }
}

function encodeLanInvite(room: LanRoom): string {
  const raw = `${room.address}:${room.port}|${room.motd}`
  const bytes = new TextEncoder().encode(raw)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `YYY1-${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

function decodeLanInvite(
  code: string
): { host: string; port: number; name?: string } | null {
  const raw = code.trim()
  if (!raw.startsWith('YYY1-')) return null
  try {
    const base64 = raw.slice(5).replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(base64)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    const text = new TextDecoder().decode(bytes)
    const [address, motd] = text.split('|')
    const match = /^(.+):(\d+)$/.exec(address)
    if (!match) return null
    const port = Number(match[2])
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return { host: match[1], port, name: motd || undefined }
  } catch {
    return null
  }
}

export function ServersPage() {
  const servers = useLauncher((state) => state.servers)
  const serversLoading = useLauncher((state) => state.serversLoading)
  const serversChecking = useLauncher((state) => state.serversChecking)
  const serversCheckedAt = useLauncher((state) => state.serversCheckedAt)
  const instances = useLauncher((state) => state.instances)
  const launch = useLauncher((state) => state.launch)
  const refreshServers = useLauncher((state) => state.refreshServers)
  const refreshServer = useLauncher((state) => state.refreshServer)
  const launchServer = useLauncher((state) => state.launchServer)
  const removeServer = useLauncher((state) => state.removeServer)
  const setPage = useLauncher((state) => state.setPage)
  const toast = useLauncher((state) => state.toast)
  const selectedInstanceId = useLauncher((state) => state.selectedInstanceId)

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<ServerView | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ServerView | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [probingId, setProbingId] = useState<string | null>(null)
  const [lanRooms, setLanRooms] = useState<LanRoom[]>(() => readLastLan()?.rooms ?? [])
  const [lanScannedAt, setLanScannedAt] = useState<number>(() => readLastLan()?.at ?? 0)
  const [lanScanning, setLanScanning] = useState(false)
  const [lanInviteOpen, setLanInviteOpen] = useState(false)
  const [lanInvite, setLanInvite] = useState('')
  const [lanError, setLanError] = useState('')
  const [diag, setDiag] = useState<MultiplayerDiagnosticView | null>(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagError, setDiagError] = useState('')
  const [wanOpen, setWanOpen] = useState(false)
  const [wanStatus, setWanStatus] = useState<MultiplayerStatus>({
    phase: 'idle',
    role: null,
    peers: []
  })
  const [wanConfig, setWanConfig] = useState<MultiplayerConfig | null>(null)
  const [wanRelays, setWanRelays] = useState('')
  const [wanCode, setWanCode] = useState('')
  const [wanJoinCode, setWanJoinCode] = useState('')
  const [wanPort, setWanPort] = useState('')
  const [wanBusy, setWanBusy] = useState(false)
  const [wanError, setWanError] = useState('')
  const [wanProbes, setWanProbes] = useState<MultiplayerRelayProbe[]>([])

  const launchActive =
    launch.status === 'preparing' || launch.status === 'starting' || launch.status === 'running'

  useEffect(() => {
    if (!serversCheckedAt || Date.now() - serversCheckedAt > REFRESH_INTERVAL) {
      void refreshServers()
    }
    const timer = setInterval(() => void refreshServers(), REFRESH_INTERVAL)
    return () => clearInterval(timer)
  }, [refreshServers, serversCheckedAt])

  const selected =
    servers.find((server) => server.id === selectedId) ?? servers[0] ?? null
  const selectedIndex = selected ? servers.findIndex((server) => server.id === selected.id) : -1
  const selectedInstance = selected?.instanceId
    ? instances.find((instance) => instance.id === selected.instanceId) ?? null
    : null
  const selectedStatus = selected?.status ?? null
  const selectedNote = selected ? selected.note.trim() : ''
  const selectedPlayers = selectedStatus?.playersSample ?? []
  const selectedServerVersion = selectedStatus ? minecraftVersionOf(selectedStatus.version) : null
  const versionMismatch = Boolean(
    selectedInstance &&
      selectedServerVersion &&
      selectedServerVersion !== selectedInstance.gameVersion
  )
  const selectedAddress = selected ? formatAddress(selected.host, selected.port) : ''
  const selectedRunning =
    Boolean(selectedInstance) && launchActive && launch.instanceId === selectedInstance?.id

  const onlineCount = servers.filter((server) => server.status.state === 'online').length
  const checkedLabel = serversCheckedAt
    ? new Date(serversCheckedAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit'
      })
    : null

  const openAdd = () => {
    setEditing(null)
    setModalOpen(true)
  }

  const scanLan = async (): Promise<void> => {
    setLanScanning(true)
    setLanError('')
    try {
      const result = await window.ccl.lan.scan()
      setLanRooms(result.rooms)
      setLanScannedAt(Date.now())
      saveLastLan(result.rooms)
      if (result.rooms.length === 0) {
        setLanError('没有发现局域网世界：房主需要先在游戏里「对局域网开放」。')
      }
    } catch (cause) {
      setLanError(cleanError(cause))
    } finally {
      setLanScanning(false)
    }
  }

  const runDiagnostics = async (): Promise<void> => {
    if (diagBusy) return
    setDiagBusy(true)
    setDiagError('')
    try {
      const result = await window.ccl.multiplayer.diagnose()
      setDiag(result)
      if (result.rooms.length > 0) {
        setLanRooms(result.rooms)
        setLanScannedAt(result.checkedAt)
        saveLastLan(result.rooms)
      }
    } catch (cause) {
      setDiagError(cleanError(cause))
    } finally {
      setDiagBusy(false)
    }
  }

  const joinLanRoom = async (host: string, port: number, name?: string): Promise<void> => {
    const instanceId = selectedInstanceId ?? instances[0]?.id
    if (!instanceId) {
      toast('info', '先在实例页选择一个实例', '联机需要一个已安装实例来启动')
      return
    }
    try {
      await window.ccl.instances.launch(instanceId, { server: { host, port, name } })
      setPage('home')
      toast('success', '正在进入局域网世界', `${host}:${port}`)
    } catch (cause) {
      toast('error', '无法进入房间', cleanError(cause))
    }
  }

  const joinByInvite = (): void => {
    const room = decodeLanInvite(lanInvite)
    if (!room) {
      setLanError('邀请码无效或已损坏')
      return
    }
    setLanError('')
    void joinLanRoom(room.host, room.port, room.name)
  }

  const copyLanInvite = async (room: LanRoom): Promise<void> => {
    const code = encodeLanInvite(room)
    await copyText(code)
    toast('success', '邀请码已复制', code)
  }

  useEffect(() => {
    let alive = true
    const apply = (value: MultiplayerStatus): void => {
      setWanStatus(value)
      if (value.inviteCode) setWanCode(value.inviteCode)
    }
    void window.ccl.multiplayer.getStatus().then((value) => {
      if (alive) apply(value)
    })
    const off = window.ccl.multiplayer.onStatus(apply)
    return () => {
      alive = false
      off()
    }
  }, [])

  const openWan = (): void => {
    setWanOpen(true)
    if (!wanConfig) {
      void window.ccl.multiplayer.getConfig().then((config) => {
        setWanConfig(config)
        setWanRelays(config.relays.join(' '))
      })
    }
  }

  const wanPortValue = (): number => {
    const fromRoom = lanRooms[0]?.port ?? 0
    const typed = Number(wanPort)
    if (Number.isInteger(typed) && typed > 0 && typed <= 65535) return typed
    return fromRoom
  }

  const createWanRoom = async (): Promise<void> => {
    const port = wanPortValue()
    if (!port) {
      setWanError('先扫描到一个局域网房间，或手动填写游戏端口')
      return
    }
    setWanBusy(true)
    setWanError('')
    try {
      const result = await window.ccl.multiplayer.startHost({
        port,
        motd: lanRooms[0]?.motd ?? '月月月联机房间'
      })
      setWanCode(result.code)
      setWanStatus(result.status)
      toast('success', '联机房间已创建', `端口 ${port}，把邀请码发给好友`)
    } catch (cause) {
      setWanError(cleanError(cause))
    } finally {
      setWanBusy(false)
    }
  }

  const copyWanCode = (): void => {
    if (!wanCode) return
    void copyText(wanCode)
      .then(() => toast('success', '邀请码已复制', '好友粘贴到跨网络联机里即可加入'))
      .catch((error) => toast('error', '复制失败', cleanError(error)))
  }

  const stopWanRoom = async (): Promise<void> => {
    setWanBusy(true)
    try {
      const value = await window.ccl.multiplayer.stop()
      setWanStatus(value)
      setWanCode('')
      toast('info', '已结束联机')
    } catch (cause) {
      setWanError(cleanError(cause))
    } finally {
      setWanBusy(false)
    }
  }

  const joinWan = async (raw?: string): Promise<void> => {
    const code = (raw ?? wanJoinCode).trim()
    if (!code) {
      setWanError('请先粘贴 YYY2- 开头的跨网络邀请码')
      return
    }
    const instanceId = selectedInstanceId ?? instances[0]?.id
    if (!instanceId) {
      toast('info', '先在实例页选择一个实例', '联机需要一个已安装实例来启动')
      return
    }
    setWanBusy(true)
    setWanError('')
    try {
      const result = await window.ccl.multiplayer.join({ code })
      setWanStatus(await window.ccl.multiplayer.getStatus())
      await window.ccl.instances.launch(instanceId, {
        server: { host: '127.0.0.1', port: result.localPort, name: result.invite.motd }
      })
      setPage('home')
      toast('success', `正在进入「${result.invite.motd}」`, '联机期间请保持启动器运行')
    } catch (cause) {
      setWanError(cleanError(cause))
    } finally {
      setWanBusy(false)
    }
  }

  const saveWanRelays = async (): Promise<void> => {
    setWanBusy(true)
    setWanError('')
    try {
      const next = await window.ccl.multiplayer.setRelays(wanRelays.split(/[\s,;，；]+/))
      setWanConfig(next)
      setWanRelays(next.relays.join(' '))
      setWanProbes([])
      toast('success', '共享节点已保存')
    } catch (cause) {
      setWanError(cleanError(cause))
    } finally {
      setWanBusy(false)
    }
  }

  const probeWanRelays = async (): Promise<void> => {
    setWanBusy(true)
    setWanError('')
    try {
      const probes = await window.ccl.multiplayer.probeRelays(wanRelays.split(/[\s,;，；]+/))
      setWanProbes(probes)
    } catch (cause) {
      setWanError(cleanError(cause))
    } finally {
      setWanBusy(false)
    }
  }

  const wanPhaseText = (value: MultiplayerStatus): string => {
    switch (value.phase) {
      case 'preparing':
        return value.detail ?? '正在准备联机引擎…'
      case 'waiting':
        return '房间已就绪，等待好友加入'
      case 'peers':
        return `已加入 ${value.peers.length} 位好友`
      case 'connecting':
        return value.detail ?? '正在连接房主…'
      case 'ready':
        return value.detail ?? '已连接'
      case 'error':
        return value.detail ?? '联机出错'
      default:
        return '未开始'
    }
  }

  const wanActive = wanStatus.phase !== 'idle' && wanStatus.phase !== 'error'

  const openEdit = (server: ServerView) => {
    setEditing(server)
    setModalOpen(true)
  }

  const closeModal = () => {
    setModalOpen(false)
    setEditing(null)
  }

  const handleLaunch = (server: ServerView) => {
    const instance = instances.find((item) => item.id === server.instanceId)
    if (!instance) {
      openEdit(server)
      return
    }
    void launchServer(server.id)
  }

  const handleProbe = async (server: ServerView) => {
    if (probingId) return
    setProbingId(server.id)
    await refreshServer(server.id)
    setProbingId(null)
  }

  const handleCopy = (server: ServerView) => {
    const address = formatAddress(server.host, server.port)
    void copyText(address)
      .then(() => toast('success', '地址已复制', address))
      .catch((error) => toast('error', '复制失败', cleanError(error)))
  }

  const handleCopyPlayer = (player: ServerPlayerSample) => {
    void copyText(player.name)
      .then(() => toast('success', '玩家名已复制', player.name))
      .catch((error) => toast('error', '复制失败', cleanError(error)))
  }

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return
    setDeleting(true)
    const removed = await removeServer(pendingDelete.id)
    setDeleting(false)
    if (removed) setPendingDelete(null)
  }

  const categoryOf = (server: ServerView): string => server.category.trim()

  return (
    <div className="page page--servers">
      <header className="page-head servers-head">
        <div className="page-head-copy">
          <h1>服务器</h1>
        </div>
        <div className="servers-head-actions">
          <button
            type="button"
            className="button button--soft"
            disabled={serversChecking}
            onClick={() => void refreshServers()}
          >
            <RefreshCw size={15} className={serversChecking ? 'spin' : ''} />
            {serversChecking ? '检测中' : '刷新状态'}
          </button>
          <button type="button" className="button button--primary" onClick={openAdd}>
            <Plus size={15} />
            添加服务器
          </button>
        </div>
      </header>

      <div className="servers-lan card">
        <span className="servers-lan-icon">
          <Wifi size={18} />
        </span>
        <div className="servers-lan-copy">
          <strong>月月月联机 · 局域网</strong>
          <span>
            同一网络下，房主在游戏里「对局域网开放」，这里扫描到房间后复制邀请码；
            好友粘贴邀请码即可用 Quick Play 直进。不在同一网络？用下面的跨网络联机。
          </span>
          {lanError && <span className="servers-lan-error">{lanError}</span>}
        </div>
        <div className="servers-lan-actions">
          <button
            type="button"
            className="button button--primary"
            disabled={lanScanning}
            onClick={() => void scanLan()}
          >
            {lanScanning ? <Spinner size={14} /> : <Wifi size={14} />}
            {lanScanning ? '扫描中' : lanRooms.length > 0 ? '重新扫描' : '扫描局域网'}
          </button>
          <button
            type="button"
            className="button button--soft"
            disabled={diagBusy}
            onClick={() => void runDiagnostics()}
          >
            {diagBusy ? <Spinner size={14} /> : <Activity size={14} />}
            {diagBusy ? '诊断中' : '联机诊断'}
          </button>
          <button
            type="button"
            className="button button--soft"
            onClick={() => setLanInviteOpen((value) => !value)}
          >
            {lanInviteOpen ? '收起邀请码' : '加入邀请码'}
          </button>
        </div>
      </div>

      {diagError && <div className="servers-lan-error">{diagError}</div>}

      {diag && (
        <div className="servers-diag card">
          <div className="servers-diag-head">
            <strong>联机诊断</strong>
            <span>
              {new Date(diag.checkedAt).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
              })}
            </span>
            <button
              type="button"
              className="button button--ghost button--sm"
              onClick={() => setDiag(null)}
            >
              收起
            </button>
          </div>
          <div className="servers-diag-checks">
            {diag.checks.map((check) => (
              <div className={`servers-diag-check is-${check.state}`} key={check.id}>
                <i aria-hidden="true" />
                <strong>{check.label}</strong>
                <span>{check.detail}</span>
              </div>
            ))}
          </div>
          <div className="servers-diag-tips">
            {diag.tips.map((tip) => (
              <span key={tip}>· {tip}</span>
            ))}
          </div>
        </div>
      )}

      {lanInviteOpen && (
        <div className="servers-lan-invite card">
          <div className="text-input" style={{ flex: 1 }}>
            <input
              value={lanInvite}
              placeholder="粘贴 YYY1- 开头的邀请码"
              spellCheck={false}
              onChange={(event) => setLanInvite(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') joinByInvite()
              }}
            />
          </div>
          <button type="button" className="button button--primary" onClick={joinByInvite}>
            加入
          </button>
        </div>
      )}

      {lanRooms.length > 0 && (
        <div className="servers-lan-rooms card">
          <div className="servers-lan-rooms-head">
            发现 {lanRooms.length} 个局域网房间
            {lanScannedAt > 0 && (
              <span>
                {' '}
                · {new Date(lanScannedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit'
                })}{' '}
                扫描
              </span>
            )}
          </div>
          {lanRooms.map((room) => (
            <div className="servers-lan-room" key={`${room.address}:${room.port}`}>
              <div className="servers-lan-room-copy">
                <strong>{room.motd}</strong>
                <span>
                  {room.address}:{room.port}
                </span>
              </div>
              <button
                type="button"
                className="button button--soft button--sm"
                onClick={() => void copyLanInvite(room)}
              >
                <Copy size={13} />
                复制邀请码
              </button>
              <button
                type="button"
                className="button button--primary button--sm"
                onClick={() => void joinLanRoom(room.address, room.port, room.motd)}
              >
                加入
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="servers-lan-hint">
        房主：进入单人世界 → Esc → 对局域网开放 → 回到这里点「扫描局域网」。
      </div>

      <div className={`servers-wan card${wanOpen ? ' is-open' : ''}`}>
        <div className="servers-wan-head">
          <span className="servers-wan-icon">
            <Globe2 size={18} />
          </span>
          <div className="servers-wan-copy">
            <strong>
              月月月联机 · 跨网络
              <em>实验</em>
            </strong>
            <span>
              不在同一网络也能进：房主创建房间，把邀请码发给好友；数据经 EasyTier 加密转发，
              无需公网 IP。联机期间双方都要保持启动器运行。
            </span>
          </div>
          <button
            type="button"
            className="button button--soft"
            onClick={() => (wanOpen ? setWanOpen(false) : openWan())}
          >
            {wanOpen ? '收起' : '打开'}
          </button>
        </div>

        {wanOpen && (
          <div className="servers-wan-body">
            {wanStatus.phase !== 'idle' && (
              <div className={`servers-wan-status is-${wanStatus.phase}`}>
                <span className="servers-wan-dot" />
                <span className="servers-wan-status-text">
                  {wanPhaseText(wanStatus)}
                  {wanStatus.role ? (
                    <em>{wanStatus.role === 'host' ? '房主' : '好友'}</em>
                  ) : null}
                </span>
                {wanStatus.peers.length > 0 && wanStatus.role === 'host' && (
                  <span className="servers-wan-peers">
                    {wanStatus.peers.map((peer) => (
                      <span key={peer.address}>
                        {peer.address}
                        {peer.latencyMs != null ? ` · ${peer.latencyMs}ms` : ''}
                      </span>
                    ))}
                  </span>
                )}
                {wanActive && wanStatus.phase !== 'preparing' && (
                  <button
                    type="button"
                    className="button button--soft button--sm"
                    disabled={wanBusy}
                    onClick={() => void stopWanRoom()}
                  >
                    结束联机
                  </button>
                )}
              </div>
            )}

            {wanError && <div className="servers-lan-error">{wanError}</div>}

            {wanActive && (
              <div className="servers-wan-live">
                {wanStatus.role === 'host' ? (
                  wanCode ? (
                    <div className="servers-wan-invite">
                      <textarea readOnly value={wanCode} rows={4} spellCheck={false} />
                      <div className="servers-wan-invite-actions">
                        <button
                          type="button"
                          className="button button--soft button--sm"
                          onClick={copyWanCode}
                        >
                          <Copy size={13} />
                          复制邀请码
                        </button>
                        <span>把邀请码发给好友；邀请码等同于房间密码。</span>
                      </div>
                    </div>
                  ) : (
                    <div className="servers-wan-note">联机引擎准备中，完成后会显示邀请码。</div>
                  )
                ) : (
                  <div className="servers-wan-note">
                    已连接房主
                    {wanStatus.localPort ? `（本地端口 ${wanStatus.localPort}）` : ''}
                    ，游戏未自动进入时可在实例里连接 127.0.0.1:
                    {wanStatus.localPort ?? '…'}。
                  </div>
                )}
              </div>
            )}

            {!wanActive && (
              <>
                <div className="servers-wan-grid">
              <section className="servers-wan-block">
                <h4>我是房主</h4>
                <p>
                  {lanRooms.length > 0
                    ? `将开放「${lanRooms[0].motd}」的 ${lanRooms[0].port} 端口。`
                    : '先扫描局域网并开好房间；也可以直接填游戏端口。'}
                  创建后保持游戏和启动器运行，退出世界即断线。
                </p>
                <div className="servers-wan-inline">
                  <div className="text-input servers-wan-port">
                    <input
                      value={wanPort}
                      inputMode="numeric"
                      placeholder={lanRooms.length > 0 ? String(lanRooms[0].port) : '游戏端口'}
                      onChange={(event) => setWanPort(event.target.value.replace(/[^\d]/g, ''))}
                    />
                  </div>
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    disabled={wanBusy || wanActive}
                    onClick={() => void createWanRoom()}
                  >
                    {wanBusy && wanStatus.phase === 'preparing' ? <Spinner size={13} /> : null}
                    创建房间
                  </button>
                </div>
              </section>

              <section className="servers-wan-block">
                <h4>我是好友</h4>
                <p>粘贴房主发来的 YYY2- 邀请码，连上后自动用 Quick Play 进入。</p>
                <div className="servers-wan-inline">
                  <div className="text-input" style={{ flex: 1 }}>
                    <input
                      value={wanJoinCode}
                      placeholder="粘贴 YYY2- 开头的跨网络邀请码"
                      spellCheck={false}
                      onChange={(event) => setWanJoinCode(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void joinWan()
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    disabled={wanBusy}
                    onClick={() => void joinWan()}
                  >
                    连接
                  </button>
                </div>
              </section>
            </div>

            <div className="servers-wan-relay">
              <span>共享节点</span>
              <div className="text-input" style={{ flex: 1 }}>
                <input
                  value={wanRelays}
                  spellCheck={false}
                  placeholder="tcp://你的共享节点:11010"
                  onChange={(event) => setWanRelays(event.target.value)}
                />
              </div>
              <button
                type="button"
                className="button button--soft button--sm"
                disabled={wanBusy}
                onClick={() => void saveWanRelays()}
              >
                保存
              </button>
              <button
                type="button"
                className="button button--soft button--sm"
                disabled={wanBusy}
                onClick={() => void probeWanRelays()}
              >
                检测
              </button>
            </div>
            {wanProbes.length > 0 && (
              <div className="servers-wan-probes">
                {wanProbes.map((probe) => (
                  <span key={probe.address} className={probe.ok ? 'is-ok' : 'is-bad'}>
                    {probe.address} {probe.ok ? `${probe.latencyMs}ms` : probe.error ?? '不可用'}
                  </span>
                ))}
              </div>
            )}
            <div className="servers-wan-foot">
              默认使用社区公共节点；节点失效或延迟高时，换成自建的 EasyTier 共享节点。
              引擎：EasyTier {wanConfig?.engineVersion ?? '2.6.4'}（LGPL-3.0，独立进程）。
            </div>
              </>
            )}
          </div>
        )}
      </div>

      <div className="servers-body">
        {serversLoading && servers.length === 0 ? (
          <div className="servers-loading card">
            <Spinner size={18} />
            正在读取服务器列表…
          </div>
        ) : servers.length === 0 ? (
          <div className="card servers-empty">
            <EmptyState
              icon={<Server size={26} />}
              title="还没有保存服务器"
              description="绑定实例后，点一次即可启动并进服。"
              action={
                <div className="picker-empty-actions">
                  <button type="button" className="button button--primary" onClick={openAdd}>
                    <Plus size={15} />
                    添加服务器
                  </button>
                  <button
                    type="button"
                    className="button button--soft"
                    onClick={() => setPage('instances')}
                  >
                    先准备实例
                  </button>
                </div>
              }
            />
          </div>
        ) : (
          <div className="server-desk">
            <aside className="server-index">
              <div className="server-index-head">
                <span>服务器</span>
                <span className="server-index-count">
                  <i className={serversChecking ? 'is-checking' : ''} />
                  {onlineCount} / {servers.length} 在线
                </span>
              </div>

              <div className="server-index-list">
                {servers.map((server, index) => {
                  const instance = server.instanceId
                    ? instances.find((item) => item.id === server.instanceId)
                    : null
                  const active = selected?.id === server.id
                  const status = server.status
                  const category = categoryOf(server)
                  return (
                    <button
                      key={server.id}
                      type="button"
                      className={`server-file ${active ? 'is-active' : ''} server-file--${status.state}`}
                      onClick={() => setSelectedId(server.id)}
                    >
                      <ServerFavicon
                        favicon={status.favicon}
                        name={server.name}
                        size={28}
                      />
                      <span className="server-file-copy">
                        {category && <span className="server-file-code">{category}</span>}
                        <strong title={server.name}>{server.name}</strong>
                        <span className="server-file-meta">
                          <i className={`server-file-dot server-file-dot--${status.state}`} />
                          {statusLabel(status, serversChecking)}
                          {status.state === 'online' && (
                            <span className="server-file-players">
                              {status.playersOnline ?? 0}/{status.playersMax ?? '—'}
                            </span>
                          )}
                          {!instance && <span className="server-file-warning">未绑定</span>}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>

              <div className="server-index-foot">
                <button type="button" className="server-index-add" onClick={openAdd}>
                  <Plus size={13} />
                  添加服务器
                </button>
                <span className="server-index-updated">
                  {serversChecking
                    ? '正在检测…'
                    : checkedLabel
                      ? `更新 ${checkedLabel}`
                      : '尚未检测'}
                </span>
              </div>
            </aside>

            {selected && selectedStatus && (
              <article
                key={selected.id}
                className={`server-dossier card server-dossier--${selectedStatus.state}`}
              >
                <header className="dossier-head">
                  <span className="dossier-file">
                    <i className="dossier-file-mark" />
                    {categoryOf(selected) || '服务器'}
                  </span>
                  <span className={`dossier-status dossier-status--${selectedStatus.state}`}>
                    {selectedStatus.state === 'online' ? (
                      <Wifi size={12} />
                    ) : selectedStatus.state === 'offline' ? (
                      <WifiOff size={12} />
                    ) : (
                      <RefreshCw
                        size={12}
                        className={serversChecking || probingId === selected.id ? 'spin' : ''}
                      />
                    )}
                    {statusLabel(selectedStatus, serversChecking)}
                  </span>
                </header>

                <div className="dossier-hero">
                  <h2>{selected.name}</h2>
                  <p className="dossier-subtitle">
                    {selectedInstance
                      ? `${selectedInstance.gameVersion} · ${
                          loaderLabel(selectedInstance.loader) ?? '原版'
                        } · ${selectedInstance.modCount} 模组`
                      : selectedStatus.version
                        ? `${selectedStatus.version} · 未绑定实例`
                        : '未绑定实例'}
                  </p>
                  {selectedStatus.state === 'online' ? (
                    <div className="dossier-players">
                      <strong>{selectedStatus.playersOnline ?? 0}</strong>
                      <span>/ {selectedStatus.playersMax ?? '—'}</span>
                      <em>在线</em>
                    </div>
                  ) : (
                    <p className="dossier-players-empty">
                      {selectedStatus.state === 'offline'
                        ? '服务器当前离线，无法读取在线人数。'
                        : '探测服务器后显示在线人数。'}
                    </p>
                  )}
                </div>

                <div className="dossier-meta">
                  <div className="dossier-cell">
                    <span>协议</span>
                    <strong>{selectedStatus.protocol ?? '—'}</strong>
                  </div>
                  <div className="dossier-cell">
                    <span>绑定实例</span>
                    <strong
                      className={selectedInstance ? '' : 'is-warning'}
                      title={selectedInstance?.name}
                    >
                      {selectedInstance?.name ?? '未绑定'}
                    </strong>
                  </div>
                </div>

                <div className="dossier-screen">
                  <div className="dossier-screen-bar">
                    <span className="dossier-screen-kicker">
                      {selectedStatus.state === 'online'
                        ? 'MOTD / LIVE'
                        : selectedStatus.state === 'offline'
                          ? 'MOTD / OFFLINE'
                          : 'MOTD / WAITING'}
                    </span>
                    <span className="dossier-screen-address">{selectedAddress}</span>
                    <span
                      className={`dossier-screen-signal dossier-screen-signal--${selectedStatus.state}`}
                    >
                      <i />
                      {selectedStatus.state === 'online'
                        ? 'ONLINE'
                        : selectedStatus.state === 'offline'
                          ? 'OFFLINE'
                          : 'UNKNOWN'}
                      {selectedStatus.state === 'online' &&
                        selectedStatus.latencyMs != null && (
                          <em>{selectedStatus.latencyMs} ms</em>
                        )}
                    </span>
                  </div>
                  {selectedStatus.state === 'online' ? (
                    <ServerMotd
                      text={selectedStatus.motd}
                      tone="light"
                      className="dossier-screen-motd"
                    />
                  ) : (
                    <p className="dossier-screen-placeholder">
                      {selectedStatus.state === 'offline'
                        ? selectedStatus.error || '无法连接服务器'
                        : '还没有探测过这个服务器'}
                    </p>
                  )}

                </div>

                <section className="dossier-roster">
                  <header className="dossier-roster-head">
                    <span
                      className="dossier-roster-title"
                      title="皮肤优先使用 Mojang 公开档案，缺失时按玩家名从 LittleSkin 读取"
                    >
                      <Users size={12} />
                      在线玩家
                    </span>
                    <span className="dossier-roster-summary">
                      {selectedStatus.state === 'online'
                        ? selectedPlayers.length > 0
                          ? `公开样本 ${selectedPlayers.length} 个 · 共 ${
                              selectedStatus.playersOnline ?? 0
                            } 人在线`
                          : `${selectedStatus.playersOnline ?? 0} 人在线 · 未公开名单`
                        : selectedStatus.state === 'offline'
                          ? '服务器离线'
                          : '等待探测'}
                    </span>
                    <button
                      type="button"
                      className="dossier-roster-refresh"
                      title="刷新玩家列表"
                      disabled={probingId === selected.id}
                      onClick={() => void handleProbe(selected)}
                    >
                      <RefreshCw
                        size={12}
                        className={probingId === selected.id ? 'spin' : ''}
                      />
                    </button>
                  </header>
                  {selectedStatus.state === 'online' ? (
                    selectedPlayers.length > 0 ? (
                      <div className="dossier-roster-grid">
                        {selectedPlayers.map((player) => (
                          <button
                            key={`${player.id ?? 'name'}:${player.name}`}
                            type="button"
                            className="dossier-player"
                            title={`复制玩家名 ${player.name}`}
                            onClick={() => handleCopyPlayer(player)}
                          >
                            <PlayerAvatar
                              name={player.name}
                              uuid={player.id}
                              size={26}
                              className="dossier-player-avatar"
                            />
                            <span>{player.name}</span>
                            <Copy size={10} className="dossier-player-copy" />
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="dossier-roster-empty">
                        服务器没有公开在线玩家名单，只提供在线人数。部分服务器会在状态信息里隐藏完整列表。
                      </p>
                    )
                  ) : (
                    <p className="dossier-roster-empty">
                      {selectedStatus.state === 'offline'
                        ? '无法读取玩家列表，服务器当前不可达。'
                        : '探测服务器后，这里会显示服务器公开的在线玩家样本。'}
                    </p>
                  )}
                </section>

                {selectedNote && (
                  <div className="dossier-note">
                    <span>NOTE</span>
                    <p>{selectedNote}</p>
                  </div>
                )}

                {versionMismatch && (
                  <p className="dossier-alert">
                    <AlertTriangle size={12} />
                    服务器版本 {selectedServerVersion} 与实例 {selectedInstance?.gameVersion} 不一致
                  </p>
                )}

                <footer className="dossier-actions">
                  <button
                    type="button"
                    className="dossier-address"
                    onClick={() => handleCopy(selected)}
                    title="复制服务器地址"
                  >
                    <span className="dossier-address-label">ADDRESS</span>
                    <span className="dossier-address-value">{selectedAddress}</span>
                    <Copy size={12} />
                  </button>
                  <button
                    type="button"
                    className="dossier-probe"
                    disabled={probingId === selected.id}
                    onClick={() => void handleProbe(selected)}
                  >
                    <RefreshCw
                      size={12}
                      className={probingId === selected.id ? 'spin' : ''}
                    />
                    探测
                  </button>
                  <span className="dossier-checked">
                    {selectedStatus.checkedAt
                      ? `上次检测 ${formatClock(selectedStatus.checkedAt)}`
                      : '尚未检测'}
                  </span>
                  <div className="dossier-buttons">
                    <IconButton label="编辑服务器" onClick={() => openEdit(selected)}>
                      <Pencil size={14} />
                    </IconButton>
                    <IconButton
                      label="移除服务器"
                      onClick={() => setPendingDelete(selected)}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                    {selectedInstance ? (
                      <button
                        type="button"
                        className="button button--primary dossier-launch"
                        disabled={launchActive}
                        onClick={() => handleLaunch(selected)}
                      >
                        {selectedRunning ? '运行中' : '启动并进服'}
                        <ArrowUpRight size={14} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="button button--primary dossier-launch"
                        onClick={() => openEdit(selected)}
                      >
                        选择实例
                        <ArrowUpRight size={14} />
                      </button>
                    )}
                  </div>
                </footer>
              </article>
            )}
          </div>
        )}
      </div>

      <ServerModal open={modalOpen} server={editing} onClose={closeModal} />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="移除这个服务器？"
        message={
          pendingDelete
            ? `只会移除「${pendingDelete.name}」这个书签，不会改动实例、存档或服务器本身。`
            : ''
        }
        confirmLabel="移除"
        danger
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  )
}

function statusLabel(status: ServerStatus, checking: boolean): string {
  if (status.state === 'online') return '在线'
  if (status.state === 'offline') return '离线'
  return checking ? '检测中' : '未检测'
}

function fileLetter(index: number): string {
  if (index < 0) return '?'
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1)
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  })
}

function minecraftVersionOf(name: string | null): string | null {
  if (!name) return null
  const matches = name.match(/\d+\.\d+(?:\.\d+)?/g)
  return matches?.length === 1 ? matches[0] : null
}

function formatAddress(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
}
