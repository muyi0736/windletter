import { contextBridge, ipcRenderer } from 'electron'
import type {
  AccountsPayload,
  FileFilter,
  LaunchLogLine,
  LaunchState,
  LauncherApi,
  MsDeviceCode,
  MsPollResult,
  TaskState
} from '../shared/types'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: LauncherApi = {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (cb) => subscribe<boolean>('window:maximized', cb)
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
    openPath: (path) => ipcRenderer.invoke('app:open-path', path),
    revealPath: (path) => ipcRenderer.invoke('app:reveal-path', path),
    pickDirectory: (title, defaultPath) =>
      ipcRenderer.invoke('app:pick-directory', title, defaultPath),
    pickFile: (title, filters?: FileFilter[]) => ipcRenderer.invoke('app:pick-file', title, filters)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch)
  },
  auth: {
    list: () => ipcRenderer.invoke('auth:list'),
    addOffline: (name) => ipcRenderer.invoke('auth:add-offline', name),
    setActive: (id) => ipcRenderer.invoke('auth:set-active', id),
    remove: (id) => ipcRenderer.invoke('auth:remove', id),
    startMicrosoft: (clientId) => ipcRenderer.invoke('auth:ms-start', clientId),
    pollMicrosoft: (sessionId): Promise<MsPollResult> =>
      ipcRenderer.invoke('auth:ms-poll', sessionId),
    cancelMicrosoft: (sessionId) => ipcRenderer.invoke('auth:ms-cancel', sessionId),
    onChanged: (cb) => subscribe<AccountsPayload>('auth:changed', cb)
  },
  versions: {
    installed: () => ipcRenderer.invoke('versions:installed'),
    manifest: (source) => ipcRenderer.invoke('versions:manifest', source),
    install: (id) => ipcRenderer.invoke('versions:install', id),
    remove: (id) => ipcRenderer.invoke('versions:remove', id),
    openFolder: (id) => ipcRenderer.invoke('versions:open-folder', id)
  },
  instances: {
    list: () => ipcRenderer.invoke('instances:list'),
    importFile: () => ipcRenderer.invoke('instances:import-file'),
    installModrinth: (request) => ipcRenderer.invoke('instances:install-modrinth', request),
    remove: (id) => ipcRenderer.invoke('instances:remove', id),
    openFolder: (id) => ipcRenderer.invoke('instances:open-folder', id),
    launch: (id) => ipcRenderer.invoke('instances:launch', id)
  },
  modrinth: {
    search: (query, offset) => ipcRenderer.invoke('modrinth:search', query, offset)
  },
  java: {
    detect: (refresh) => ipcRenderer.invoke('java:detect', refresh),
    downloadForVersion: (versionId) => ipcRenderer.invoke('java:download-for-version', versionId)
  },
  launch: {
    start: (versionId) => ipcRenderer.invoke('launch:start', versionId),
    cancel: () => ipcRenderer.invoke('launch:cancel'),
    stop: () => ipcRenderer.invoke('launch:stop'),
    getState: () => ipcRenderer.invoke('launch:get-state'),
    getLogs: () => ipcRenderer.invoke('launch:get-logs'),
    onState: (cb) => subscribe<LaunchState>('launch:state', cb),
    onLog: (cb) => subscribe<LaunchLogLine>('launch:log', cb)
  },
  tasks: {
    list: () => ipcRenderer.invoke('tasks:list'),
    cancel: (id) => ipcRenderer.invoke('tasks:cancel', id),
    onUpdate: (cb) => subscribe<TaskState>('tasks:update', cb)
  },
  logs: {
    openFolder: () => ipcRenderer.invoke('logs:open-folder'),
    latestPath: () => ipcRenderer.invoke('logs:latest-path'),
    readLatest: () => ipcRenderer.invoke('logs:read-latest')
  }
}

contextBridge.exposeInMainWorld('ccl', api)

export type { MsDeviceCode }
