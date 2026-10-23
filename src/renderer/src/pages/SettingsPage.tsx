import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  Coffee,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  MemoryStick,
  Monitor,
  Moon,
  Palette,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  UserRound,
  Wrench
} from 'lucide-react'
import type { AccentName } from '@shared/types'
import { useLauncher } from '../store'
import { cleanError, formatMemory, javaRequirement, loaderLabel } from '../lib/format'
import {
  Badge,
  EmptyState,
  IconButton,
  NumberField,
  Segmented,
  SettingSlider,
  Spinner,
  Switch
} from '../components/ui'
import { Avatar } from '../components/visuals'

type SectionKey = 'launch' | 'java' | 'download' | 'appearance' | 'account'

const NAV: { key: SectionKey; label: string; icon: typeof SlidersHorizontal }[] = [
  { key: 'launch', label: '启动设置', icon: SlidersHorizontal },
  { key: 'java', label: 'Java 环境', icon: Coffee },
  { key: 'download', label: '下载设置', icon: Download },
  { key: 'appearance', label: '外观主题', icon: Palette },
  { key: 'account', label: '账户与登录', icon: ShieldCheck }
]

const JAVA_SOURCE_LABELS: Record<string, string> = {
  custom: '手动指定',
  path: 'PATH 环境',
  scan: '自动扫描',
  runtime: '启动器运行时'
}

const ACCENTS: { value: AccentName; label: string; color: string }[] = [
  { value: 'cyan', label: '青碧', color: '#12aebe' },
  { value: 'blue', label: '潮蓝', color: '#3478f6' },
  { value: 'green', label: '森绿', color: '#1f9d78' },
  { value: 'orange', label: '暖橙', color: '#dd832e' }
]

function SettingsSection({
  id,
  icon,
  title,
  subtitle,
  children
}: {
  id: SectionKey
  icon: ReactNode
  title: string
  subtitle: string
  children: ReactNode
}) {
  return (
    <section className="settings-section card" id={`settings-${id}`}>
      <header className="settings-section-head">
        <span className="settings-section-icon">{icon}</span>
        <div>
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
      </header>
      <div className="settings-rows">{children}</div>
    </section>
  )
}

function SettingsRow({
  title,
  description,
  wide = false,
  children
}: {
  title: string
  description?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div className={`settings-row ${wide ? 'settings-row--wide' : ''}`}>
      <div className="settings-row-copy">
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  )
}

export function SettingsPage() {
  const settings = useLauncher((state) => state.settings)
  const appInfo = useLauncher((state) => state.appInfo)
  const accounts = useLauncher((state) => state.accounts)
  const installed = useLauncher((state) => state.installed)
  const selectedId = useLauncher((state) => state.selectedVersionId)
  const javaList = useLauncher((state) => state.javaList)
  const javaLoading = useLauncher((state) => state.javaLoading)
  const tasks = useLauncher((state) => state.tasks)
  const patchSettings = useLauncher((state) => state.patchSettings)
  const refreshJava = useLauncher((state) => state.refreshJava)
  const downloadJava = useLauncher((state) => state.downloadJava)
  const cancelTask = useLauncher((state) => state.cancelTask)
  const setAccountModalOpen = useLauncher((state) => state.setAccountModalOpen)
  const toast = useLauncher((state) => state.toast)

  const [activeSection, setActiveSection] = useState<SectionKey>('launch')
  const [jvmArgs, setJvmArgs] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientIdError, setClientIdError] = useState('')
  const [savingClientId, setSavingClientId] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  const selected = installed.find((version) => version.id === selectedId) ?? null
  const account = accounts.accounts.find((item) => item.id === accounts.activeId) ?? null
  const totalMemory = appInfo?.totalMemoryGb ?? 16
  const memoryMax = Math.max(
    settings?.maxMemoryMb ?? 2048,
    Math.min(32768, Math.max(2048, Math.round((totalMemory * 1024) / 512) * 512))
  )
  const memoryMin = Math.min(1024, settings?.maxMemoryMb ?? 1024)
  const javaTask = tasks.find(
    (task) => task.kind === 'java' && task.versionId === selectedId && task.status === 'running'
  )
  const hasCompatibleJava = selected?.javaMajor
    ? javaList.some(
        (java) =>
          java.major === selected.javaMajor ||
          (selected.javaMajor !== 8 && java.major >= (selected.javaMajor ?? 0))
      )
    : javaList.length > 0

  useEffect(() => {
    setJvmArgs(settings?.extraJvmArgs ?? '')
  }, [settings?.extraJvmArgs])

  useEffect(() => {
    setClientId(settings?.msClientId ?? '')
  }, [settings?.msClientId])

  if (!settings) return null

  const scrollTo = (key: SectionKey) => {
    setActiveSection(key)
    const target =
      scrollRef.current?.querySelector<HTMLElement>(`#settings-${key}`) ??
      document.getElementById(`settings-${key}`)
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const commitJvmArgs = () => {
    if (jvmArgs !== settings.extraJvmArgs) {
      void patchSettings({ extraJvmArgs: jvmArgs }).then((next) => {
        if (next) toast('success', 'JVM 参数已保存')
      })
    }
  }

  const chooseGameDir = async () => {
    const path = await window.ccl.app.pickDirectory('选择 Minecraft 游戏目录', settings.gameDir)
    if (!path) return
    const next = await patchSettings({ gameDir: path })
    if (next) {
      toast('success', '游戏目录已更新', path)
      void refreshJava(true)
    }
  }

  const openGameDir = () => {
    void window.ccl.app.openPath(settings.gameDir).catch((error) => {
      toast('error', '无法打开游戏目录', cleanError(error))
    })
  }

  const chooseJava = async () => {
    const path = await window.ccl.app.pickFile('选择 java.exe', [
      { name: 'Java 可执行文件', extensions: ['exe'] }
    ])
    if (!path) return
    const next = await patchSettings({ javaPath: path })
    if (next) {
      toast('success', '已指定 Java 运行时', path)
      void refreshJava(true)
    }
  }

  const useJava = async (path: string | null) => {
    const next = await patchSettings({ javaPath: path })
    if (next) {
      toast('success', path ? '已切换 Java 运行时' : '已恢复自动管理 Java')
      void refreshJava(true)
    }
  }

  const saveClientId = async () => {
    const value = clientId.trim()
    if (value && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      setClientIdError('Client ID 应为标准 UUID 格式')
      return
    }
    setClientIdError('')
    setSavingClientId(true)
    const next = await patchSettings({ msClientId: value })
    setSavingClientId(false)
    if (next) toast('success', '微软登录配置已保存', value ? undefined : '已清空 Client ID')
  }

  const externalLauncherName = settings.externalLauncherPath
    ? settings.externalLauncherPath.split(/[\\/]/).pop() ?? settings.externalLauncherPath
    : ''

  const chooseExternalLauncher = async () => {
    const path = await window.ccl.app.pickFile('选择 PCL2 CE 或 Prism 可执行文件', [
      { name: '启动器程序', extensions: ['exe'] }
    ])
    if (!path) return
    const next = await patchSettings({ externalLauncherPath: path })
    if (next) toast('success', '外部正版启动器已设置', path)
  }

  const openExternalLauncher = () => {
    if (!settings.externalLauncherPath) return
    void window.ccl.app.openPath(settings.externalLauncherPath).catch((error) => {
      toast('error', '无法打开外部启动器', cleanError(error))
    })
  }

  const clearExternalLauncher = async () => {
    const next = await patchSettings({ externalLauncherPath: null })
    if (next) toast('info', '已清除外部启动器路径')
  }

  return (
    <div className="page page--settings">
      <header className="page-head settings-head">
        <div className="page-head-copy">
          <span className="page-eyebrow">
            <Wrench size={14} />
            设置
          </span>
          <h1>把风信调成你的样子</h1>
          <p>调整启动参数、Java 环境、下载策略与界面外观，所有更改会立即保存在本机。</p>
        </div>
        <div className="settings-head-badge">
          <MemoryStick size={14} />
          系统内存 {totalMemory} GB
        </div>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav card" aria-label="设置分类">
          {NAV.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.key}
                type="button"
                className={`settings-nav-item ${activeSection === item.key ? 'is-active' : ''}`}
                onClick={() => scrollTo(item.key)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
              </button>
            )
          })}
          <div className="settings-nav-foot">
            <span>风信启动器</span>
            <small>v{appInfo?.version ?? '0.4.1'}</small>
          </div>
        </nav>

        <div className="settings-scroll" ref={scrollRef}>
          <SettingsSection
            id="launch"
            icon={<SlidersHorizontal size={18} />}
            title="启动设置"
            subtitle="控制游戏目录、内存与启动行为"
          >
            <SettingsRow
              wide
              title="游戏目录"
              description="版本、存档、资源与模组都会保存在这个目录中"
            >
              <div className="path-control">
                <div className="path-box" title={settings.gameDir}>
                  <FolderOpen size={14} />
                  <span>{settings.gameDir}</span>
                </div>
                <div className="path-actions">
                  <button type="button" className="button button--soft button--sm" onClick={() => void chooseGameDir()}>
                    更换目录
                  </button>
                  <button type="button" className="button button--ghost button--sm" onClick={openGameDir}>
                    <FolderOpen size={13} />
                    打开
                  </button>
                </div>
              </div>
            </SettingsRow>

            <SettingsRow
              title="内存分配"
              description={`推荐为游戏分配 ${Math.max(2, Math.round(totalMemory / 4))}–${Math.max(4, Math.round(totalMemory / 2))} GB，过大可能导致系统卡顿`}
            >
              <SettingSlider
                ariaLabel="游戏内存分配"
                value={settings.maxMemoryMb}
                min={memoryMin}
                max={memoryMax}
                step={512}
                format={(value) => formatMemory(value)}
                onCommit={(value) => void patchSettings({ maxMemoryMb: value })}
              />
            </SettingsRow>

            <SettingsRow
              title="自定义游戏分辨率"
              description={
                settings.customResolution
                  ? `${settings.windowWidth} × ${settings.windowHeight}`
                  : '使用游戏内设置或默认窗口大小'
              }
            >
              <div className="resolution-control">
                <Switch
                  checked={settings.customResolution}
                  label="启用自定义分辨率"
                  onChange={(checked) => void patchSettings({ customResolution: checked })}
                />
                {settings.customResolution && (
                  <div className="resolution-fields">
                    <NumberField
                      ariaLabel="窗口宽度"
                      value={settings.windowWidth}
                      min={320}
                      max={7680}
                      suffix="宽"
                      onCommit={(value) => void patchSettings({ windowWidth: value })}
                    />
                    <span>×</span>
                    <NumberField
                      ariaLabel="窗口高度"
                      value={settings.windowHeight}
                      min={240}
                      max={4320}
                      suffix="高"
                      onCommit={(value) => void patchSettings({ windowHeight: value })}
                    />
                  </div>
                )}
              </div>
            </SettingsRow>

            <SettingsRow title="启动后隐藏启动器" description="游戏进程创建后自动最小化到任务栏">
              <Switch
                checked={settings.hideAfterLaunch}
                label="启动后隐藏启动器"
                onChange={(checked) => void patchSettings({ hideAfterLaunch: checked })}
              />
            </SettingsRow>

            <SettingsRow
              wide
              title="额外 JVM 参数"
              description="高级选项，留空即使用启动器默认参数。修改后离开输入框立即保存"
            >
              <textarea
                className="text-area"
                rows={3}
                value={jvmArgs}
                placeholder="例如：-XX:+UseG1GC -Dfile.encoding=UTF-8"
                spellCheck={false}
                onChange={(event) => setJvmArgs(event.target.value)}
                onBlur={commitJvmArgs}
              />
            </SettingsRow>

            <div className="settings-tip">
              <Info size={14} />
              <span>
                当前启动：{formatMemory(settings.maxMemoryMb)} 内存 ·{' '}
                {settings.extraJvmArgs ? '已添加自定义 JVM 参数' : '默认 JVM 参数'}
              </span>
            </div>
          </SettingsSection>

          <SettingsSection
            id="java"
            icon={<Coffee size={18} />}
            title="Java 环境"
            subtitle="选择或自动下载运行 Minecraft 所需的 Java"
          >
            <SettingsRow
              title="自动下载 Java 运行时"
              description="缺少合适版本时，从 Mojang 官方渠道获取对应运行时"
            >
              <Switch
                checked={settings.autoJava}
                label="自动下载 Java"
                onChange={(checked) => void patchSettings({ autoJava: checked })}
              />
            </SettingsRow>

            <SettingsRow wide title="Java 路径" description="留空则由启动器自动管理">
              <div className="path-control">
                <div className={`path-box ${settings.javaPath ? '' : 'is-muted'}`} title={settings.javaPath ?? undefined}>
                  <Coffee size={14} />
                  <span>{settings.javaPath ?? '自动选择最合适的 Java 运行时'}</span>
                </div>
                <div className="path-actions">
                  <button type="button" className="button button--soft button--sm" onClick={() => void chooseJava()}>
                    选择 java.exe
                  </button>
                  {settings.javaPath && (
                    <button
                      type="button"
                      className="button button--ghost button--sm"
                      onClick={() => void useJava(null)}
                    >
                      恢复自动
                    </button>
                  )}
                </div>
              </div>
            </SettingsRow>

            {selected?.javaMajor && (
              <div className={`java-requirement ${hasCompatibleJava ? 'is-ready' : ''}`}>
                <span className="java-requirement-icon">
                  {hasCompatibleJava ? <Check size={17} /> : <Cpu size={17} />}
                </span>
                <div className="java-requirement-copy">
                  <strong>
                    {selected.id}
                    {selected.loader ? ` · ${loaderLabel(selected.loader)}` : ''} 需要 {javaRequirement(selected.javaMajor)}
                  </strong>
                  <p>
                    {javaTask
                      ? `${javaTask.stage} · ${Math.round(javaTask.progress)}%`
                      : hasCompatibleJava
                        ? '已经在系统中找到兼容的 Java 运行时'
                        : settings.autoJava
                          ? '启动游戏时会自动下载，也可以现在提前准备'
                          : '未找到兼容 Java，自动下载已关闭，请手动指定或下载运行时'}
                  </p>
                  {javaTask && (
                    <div className="java-requirement-progress">
                      <div className="mini-progress">
                        <span style={{ width: `${javaTask.progress}%` }} />
                      </div>
                      <button type="button" className="link-button" onClick={() => void cancelTask(javaTask.id)}>
                        取消
                      </button>
                    </div>
                  )}
                </div>
                {!hasCompatibleJava && !javaTask && (
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    onClick={() => void downloadJava(selected.id)}
                  >
                    <Download size={13} />
                    下载 Java {selected.javaMajor}
                  </button>
                )}
                {hasCompatibleJava && <Badge tone="success">已就绪</Badge>}
              </div>
            )}

            <div className="java-list-head">
              <div>
                <strong>已检测到的 Java</strong>
                <span>{javaLoading ? '正在扫描…' : `${javaList.length} 个运行时`}</span>
              </div>
              <IconButton
                label="重新扫描 Java"
                tone="soft"
                disabled={javaLoading}
                onClick={() => void refreshJava(true)}
              >
                <RefreshCw size={14} className={javaLoading ? 'spin' : ''} />
              </IconButton>
            </div>

            <div className="java-list">
              {javaLoading && javaList.length === 0 && (
                <div className="java-loading">
                  <Spinner size={16} />
                  正在扫描系统中的 Java…
                </div>
              )}
              {!javaLoading && javaList.length === 0 && (
                <EmptyState
                  icon={<Coffee size={22} />}
                  title="没有检测到 Java"
                  description="开启自动下载，或手动选择 java.exe。启动游戏时也会自动准备。"
                />
              )}
              {javaList.map((java) => {
                const pinned = settings.javaPath === java.path
                return (
                  <div key={java.path} className={`java-item ${pinned ? 'is-pinned' : ''}`}>
                    <span className="java-item-icon">J{java.major}</span>
                    <div className="java-item-copy">
                      <strong title={java.path}>{java.path}</strong>
                      <span>
                        Java {java.version} · {java.vendor} · {java.arch} ·{' '}
                        {JAVA_SOURCE_LABELS[java.source] ?? java.source}
                      </span>
                    </div>
                    {pinned ? (
                      <Badge tone="accent">
                        <Check size={11} />
                        已指定
                      </Badge>
                    ) : (
                      <button
                        type="button"
                        className="button button--ghost button--xs"
                        onClick={() => void useJava(java.path)}
                      >
                        使用
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </SettingsSection>

          <SettingsSection
            id="download"
            icon={<Download size={18} />}
            title="下载设置"
            subtitle="选择下载源并调整并发下载数量"
          >
            <SettingsRow
              wide
              title="下载源"
              description="镜像源通常在中国大陆网络下更快，下载完成后都会校验文件完整性"
            >
              <div className="download-source-setting">
                <Segmented
                  value={settings.source}
                  options={[
                    { value: 'mirror', label: 'BMCLAPI 镜像' },
                    { value: 'official', label: 'Mojang 官方' }
                  ]}
                  onChange={(value) => {
                    void patchSettings({ source: value })
                  }}
                />
                <p className="source-description">
                  <Globe size={13} />
                  {settings.source === 'mirror'
                    ? '使用 BMCLAPI 加速线路，兼容官方版本元数据与校验值。'
                    : '直接连接 Mojang 官方服务器，适合海外网络环境。'}
                </p>
              </div>
            </SettingsRow>

            <SettingsRow
              title="并发下载数"
              description="同时进行的文件下载数量，过高可能被网络环境限制"
            >
              <SettingSlider
                ariaLabel="下载并发数量"
                value={settings.downloadConcurrency}
                min={4}
                max={64}
                step={4}
                format={(value) => `${value} 个`}
                onCommit={(value) => void patchSettings({ downloadConcurrency: value })}
              />
            </SettingsRow>

            <div className="settings-tip">
              <HardDrive size={14} />
              <span>下载的文件会跳过已经完整校验的资源，重复安装只会补齐缺失部分。</span>
            </div>
          </SettingsSection>

          <SettingsSection
            id="appearance"
            icon={<Palette size={18} />}
            title="外观主题"
            subtitle="选择适合当前环境的配色方案"
          >
            <SettingsRow title="界面主题" description="跟随系统会随 Windows 的深浅色设置自动切换">
              <Segmented
                value={settings.theme}
                options={[
                  {
                    value: 'light',
                    label: (
                      <span className="segmented-with-icon">
                        <Sun size={14} />
                        浅色
                      </span>
                    )
                  },
                  {
                    value: 'dark',
                    label: (
                      <span className="segmented-with-icon">
                        <Moon size={14} />
                        深色
                      </span>
                    )
                  },
                  {
                    value: 'system',
                    label: (
                      <span className="segmented-with-icon">
                        <Monitor size={14} />
                        跟随系统
                      </span>
                    )
                  }
                ]}
                onChange={(value) => void patchSettings({ theme: value })}
              />
            </SettingsRow>

            <SettingsRow title="主题色" description="用于按钮、强调文字与状态高亮的颜色">
              <div className="accent-swatches">
                {ACCENTS.map((accent) => (
                  <button
                    key={accent.value}
                    type="button"
                    className={`accent-swatch ${settings.accent === accent.value ? 'is-active' : ''}`}
                    style={{ '--swatch': accent.color } as React.CSSProperties}
                    title={accent.label}
                    aria-label={`主题色：${accent.label}`}
                    onClick={() => void patchSettings({ accent: accent.value })}
                  >
                    {settings.accent === accent.value && <Check size={13} strokeWidth={3} />}
                  </button>
                ))}
                <span className="accent-name">
                  {ACCENTS.find((accent) => accent.value === settings.accent)?.label}
                </span>
              </div>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection
            id="account"
            icon={<ShieldCheck size={18} />}
            title="账户与登录"
            subtitle="管理启动游戏使用的账户与微软登录配置"
          >
            <SettingsRow wide title="当前账户" description="启动游戏时会使用这个账户的玩家身份">
              {account ? (
                <div className="settings-account">
                  <Avatar name={account.name} seed={account.uuid} size={38} />
                  <div className="settings-account-copy">
                    <strong>{account.name}</strong>
                    <span>{account.type === 'microsoft' ? '微软正版账户' : '离线账户'}</span>
                  </div>
                  <Badge tone={account.type === 'microsoft' ? 'accent' : 'neutral'}>
                    {account.type === 'microsoft' ? 'Microsoft' : '离线'}
                  </Badge>
                  <button
                    type="button"
                    className="button button--soft button--sm"
                    onClick={() => setAccountModalOpen(true)}
                  >
                    <UserRound size={13} />
                    管理账户
                  </button>
                </div>
              ) : (
                <div className="settings-account is-empty">
                  <span className="settings-account-placeholder">
                    <UserRound size={18} />
                  </span>
                  <div className="settings-account-copy">
                    <strong>尚未添加账户</strong>
                    <span>添加离线账户或登录微软账户后即可启动游戏</span>
                  </div>
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    onClick={() => setAccountModalOpen(true)}
                  >
                    添加账户
                  </button>
                </div>
              )}
            </SettingsRow>

            <SettingsRow
              wide
              title="微软登录 Client ID"
              description="使用你自己的 Azure 应用完成 Microsoft 设备代码登录"
            >
              <div className="client-id-control">
                <div className={`text-input ${clientIdError ? 'has-error' : ''}`}>
                  <input
                    value={clientId}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    spellCheck={false}
                    onChange={(event) => {
                      setClientId(event.target.value)
                      if (clientIdError) setClientIdError('')
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void saveClientId()
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="button button--soft button--sm"
                  disabled={savingClientId || clientId.trim() === settings.msClientId}
                  onClick={() => void saveClientId()}
                >
                  {savingClientId ? <Spinner size={13} /> : <Check size={13} />}
                  保存
                </button>
              </div>
              {clientIdError && <span className="form-error">{clientIdError}</span>}
              <div className="ms-config-note">
                <p>
                  在 Azure 应用注册中新建应用并启用「允许公共客户端流」，无需客户端密码。将应用的
                  Client ID 填入此处即可使用设备代码登录。
                </p>
                <div className="ms-config-links">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void window.ccl.app.openExternal(
                        'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'
                      )
                    }
                  >
                    <ExternalLink size={12} />
                    打开 Azure 应用注册
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      void window.ccl.app.openExternal(
                        'https://learn.microsoft.com/entra/identity-platform/v2-oauth2-device-code'
                      )
                    }
                  >
                    <ExternalLink size={12} />
                    了解设备代码流
                  </button>
                </div>
              </div>
            </SettingsRow>

            <SettingsRow
              wide
              title="外部正版登录（临时）"
              description="Minecraft 目前限制新的第三方 Client ID；暂时用 PCL2 CE / Prism 完成正版登录与启动。"
            >
              <div className="external-launcher-control">
                {settings.externalLauncherPath ? (
                  <>
                    <div className="external-launcher-path" title={settings.externalLauncherPath}>
                      <strong>{externalLauncherName}</strong>
                      <span>{settings.externalLauncherPath}</span>
                    </div>
                    <button type="button" className="button button--primary button--sm" onClick={openExternalLauncher}>
                      <Play size={13} fill="currentColor" />
                      打开
                    </button>
                    <button type="button" className="button button--soft button--sm" onClick={() => void chooseExternalLauncher()}>
                      <FolderOpen size={13} />
                      更换
                    </button>
                    <button type="button" className="button button--ghost button--sm" onClick={() => void clearExternalLauncher()}>
                      清除
                    </button>
                  </>
                ) : (
                  <button type="button" className="button button--soft button--sm" onClick={() => void chooseExternalLauncher()}>
                    <FolderOpen size={13} />
                    选择 PCL2 CE / Prism
                  </button>
                )}
              </div>
              <div className="ms-config-note">
                <p>
                  这是临时方案：风信只负责打开外部启动器，不会读取或保存它的微软令牌；正版账户登录和游戏启动仍在外部启动器内完成。
                </p>
              </div>
            </SettingsRow>
          </SettingsSection>

          <div className="settings-footer-note">
            <Info size={13} />
            设置保存在 {appInfo?.configDir ?? '本机应用数据目录'}
          </div>
        </div>
      </div>
    </div>
  )
}
