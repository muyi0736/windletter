export type ThemeMode = 'light' | 'dark' | 'system'
export type AccentName = 'cyan' | 'blue' | 'green' | 'orange'
export type DownloadSource = 'official' | 'mirror'
export type AccountType = 'offline' | 'microsoft'
export type InstanceLoader = 'fabric' | 'quilt' | 'vanilla'
export type InstanceSource = 'local' | 'modrinth'

export interface LauncherSettings {
  theme: ThemeMode
  accent: AccentName
  source: DownloadSource
  gameDir: string
  javaPath: string | null
  autoJava: boolean
  maxMemoryMb: number
  extraJvmArgs: string
  downloadConcurrency: number
  lastVersionId: string | null
  lastInstanceId: string | null
  externalLauncherPath: string | null
  msClientId: string
  hideAfterLaunch: boolean
  customResolution: boolean
  windowWidth: number
  windowHeight: number
}

export interface StoredAccount {
  id: string
  type: AccountType
  name: string
  uuid: string
  accessToken: string
  refreshToken?: string
  clientId?: string
  expiresAt?: number
  addedAt: number
}

export interface AccountView {
  id: string
  type: AccountType
  name: string
  uuid: string
}

export interface AccountsPayload {
  accounts: AccountView[]
  activeId: string | null
}

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  totalMemoryGb: number
  gameDir: string
  configDir: string
  logDir: string
}

export interface VersionSummary {
  id: string
  type: string
  releaseTime: string
}

export interface VersionManifestView {
  latest: { release: string; snapshot: string }
  versions: VersionSummary[]
  source: DownloadSource
  fetchedAt: number
}

export interface InstalledVersion {
  id: string
  type: string
  releaseTime: string | null
  lastPlayed: number | null
  loader: string | null
  hasJar: boolean
  javaMajor: number | null
  inheritsFrom: string | null
}

export interface JavaInfo {
  path: string
  version: string
  major: number
  vendor: string
  arch: string
  source: 'custom' | 'path' | 'scan' | 'runtime'
}

export interface DownloadDetail {
  current: number
  total: number
  bytesDone: number
  bytesTotal: number
  speed: number
}

export type TaskStatus = 'running' | 'done' | 'error' | 'cancelled'

export interface TaskState {
  id: string
  kind: 'install' | 'java' | 'modpack'
  title: string
  stage: string
  progress: number
  detail: DownloadDetail
  status: TaskStatus
  message?: string
  error?: string
  versionId?: string
  instanceId?: string
  projectId?: string
  createdAt: number
}

export type LaunchStatus = 'idle' | 'preparing' | 'starting' | 'running' | 'exited' | 'error'

export interface LaunchState {
  status: LaunchStatus
  message: string
  progress: number | null
  stage: string | null
  versionId: string | null
  instanceId: string | null
  pid: number | null
  startedAt: number | null
  exitCode: number | null
  error: string | null
  speed: number | null
}

export interface InstanceSummary {
  id: string
  name: string
  summary: string
  iconUrl: string | null
  gameVersion: string
  loader: InstanceLoader
  loaderVersion: string | null
  versionId: string
  javaMajor: number | null
  modCount: number
  source: InstanceSource
  projectId: string | null
  lastPlayed: number | null
  installedAt: number
}

export interface ModrinthProjectView {
  projectId: string
  slug: string
  title: string
  description: string
  author: string
  iconUrl: string | null
  downloads: number
  categories: string[]
  gameVersions: string[]
  latestVersion: string | null
}

export interface ModrinthSearchView {
  hits: ModrinthProjectView[]
  totalHits: number
  offset: number
}

export interface ModrinthInstallRequest {
  projectId: string
  title: string
  iconUrl: string | null
  summary: string
}

export interface LaunchLogLine {
  time: number
  stream: 'stdout' | 'stderr' | 'system'
  text: string
}

export interface MsDeviceCode {
  sessionId: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
  message: string
}

export interface MsPollResult {
  status: 'pending' | 'slow_down' | 'success' | 'expired' | 'error'
  message?: string
  accounts?: AccountsPayload
}

export interface FileFilter {
  name: string
  extensions: string[]
}

export interface LauncherApi {
  window: {
    minimize: () => Promise<void>
    toggleMaximize: () => Promise<boolean>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    onMaximizedChange: (cb: (maximized: boolean) => void) => () => void
  }
  app: {
    info: () => Promise<AppInfo>
    openExternal: (url: string) => Promise<void>
    openPath: (path: string) => Promise<void>
    revealPath: (path: string) => Promise<void>
    pickDirectory: (title?: string, defaultPath?: string) => Promise<string | null>
    pickFile: (title?: string, filters?: FileFilter[]) => Promise<string | null>
  }
  settings: {
    get: () => Promise<LauncherSettings>
    update: (patch: Partial<LauncherSettings>) => Promise<LauncherSettings>
  }
  auth: {
    list: () => Promise<AccountsPayload>
    addOffline: (name: string) => Promise<AccountsPayload>
    setActive: (id: string) => Promise<AccountsPayload>
    remove: (id: string) => Promise<AccountsPayload>
    startMicrosoft: (clientId?: string) => Promise<MsDeviceCode>
    pollMicrosoft: (sessionId: string) => Promise<MsPollResult>
    cancelMicrosoft: (sessionId: string) => Promise<void>
    onChanged: (cb: (payload: AccountsPayload) => void) => () => void
  }
  versions: {
    installed: () => Promise<InstalledVersion[]>
    manifest: (source?: DownloadSource) => Promise<VersionManifestView>
    install: (id: string) => Promise<TaskState>
    remove: (id: string) => Promise<void>
    openFolder: (id: string) => Promise<void>
  }
  instances: {
    list: () => Promise<InstanceSummary[]>
    importFile: () => Promise<TaskState | null>
    installModrinth: (request: ModrinthInstallRequest) => Promise<TaskState>
    remove: (id: string) => Promise<void>
    openFolder: (id: string) => Promise<void>
    launch: (id: string) => Promise<void>
  }
  modrinth: {
    search: (query: string, offset?: number) => Promise<ModrinthSearchView>
  }
  java: {
    detect: (refresh?: boolean) => Promise<JavaInfo[]>
    downloadForVersion: (versionId: string) => Promise<TaskState>
  }
  launch: {
    start: (versionId: string) => Promise<void>
    cancel: () => Promise<void>
    stop: () => Promise<void>
    getState: () => Promise<LaunchState>
    getLogs: () => Promise<LaunchLogLine[]>
    onState: (cb: (state: LaunchState) => void) => () => void
    onLog: (cb: (line: LaunchLogLine) => void) => () => void
  }
  tasks: {
    list: () => Promise<TaskState[]>
    cancel: (id: string) => Promise<void>
    onUpdate: (cb: (task: TaskState) => void) => () => void
  }
  logs: {
    openFolder: () => Promise<void>
    latestPath: () => Promise<string | null>
    readLatest: () => Promise<string>
  }
}
