import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, parse, resolve } from 'node:path'
import type {
  DownloadSource,
  FileFilter,
  InstanceSummary,
  LauncherSettings,
  ModrinthInstallRequest
} from '../shared/types'
import {
  getCacheDir,
  getConfigDir,
  getLogDir,
  getSettings,
  loadConfig,
  ensureDirs,
  updateSettings
} from './core/config'
import { setContentCacheDir } from './core/contentCache'
import {
  activateAccount,
  addOfflineAccount,
  cancelMicrosoftLogin,
  deleteAccount,
  pollMicrosoftLogin,
  setAccountNotifier,
  startMicrosoftLogin
} from './core/auth'
import { accountsPayload } from './core/config'
import {
  deleteInstance,
  getInstance,
  getInstanceMinecraftDir,
  listInstances,
  requireInstanceId
} from './core/instances'
import { clearJavaCache, chooseJava, detectJava, ensureJavaForVersion } from './core/java'
import { installVanillaVersion } from './core/installer'
import { importModpack } from './core/modpacks'
import {
  downloadModpackArchive,
  pickModpackVersion,
  searchModpacks
} from './core/modrinth'
import {
  cancelLaunch,
  getLatestLogPath,
  getLaunchLogs,
  getLaunchState,
  isGameActive,
  launchGame,
  setLauncherEvents,
  stopGame
} from './core/launcher'
import { getVersionManifest, versionView } from './core/mojang'
import { taskManager } from './core/tasks'
import {
  invalidateVersionCache,
  listInstalledVersions,
  removeVersionFolder
} from './core/versions'
import { resolveVersion } from './core/version'

app.setName('风信启动器')

function resolveDataRoot(): string {
  const override =
    process.env.WINDLETTER_DATA_DIR?.trim() || process.env.CYAN_DATA_DIR?.trim()
  if (override) return resolve(override)
  if (app.isPackaged) {
    // 数据目录跟随安装盘，默认放在安装目录旁边，避免占用系统盘。
    return join(dirname(process.execPath), '..', 'WindletterData')
  }
  return join(app.getPath('appData'), 'Windletter')
}

app.setPath('userData', resolveDataRoot())
app.setAppUserModelId('com.windletter.launcher')

let mainWindow: BrowserWindow | null = null
let allowClose = false
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

function requireVersionId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw new Error('无效的版本名称')
  if (value.includes('/') || value.includes('\\') || value.includes('..')) throw new Error('无效的版本名称')
  return value
}

function requireSource(value: unknown): DownloadSource | undefined {
  return value === 'official' || value === 'mirror' ? value : undefined
}

async function latestLogFile(): Promise<string | null> {
  const current = getLatestLogPath()
  if (current && existsSync(current)) return current
  try {
    const files = await fs.readdir(getLogDir())
    const logs = files.filter((name) => name.startsWith('launch-') && name.endsWith('.log')).sort()
    return logs.length ? join(getLogDir(), logs[logs.length - 1]) : null
  } catch {
    return null
  }
}

async function finalizeModpack(instance: InstanceSummary): Promise<{ instanceId: string }> {
  invalidateVersionCache(getSettings().gameDir)
  await updateSettings({
    lastVersionId: instance.gameVersion,
    lastInstanceId: instance.id
  }).catch(() => undefined)
  return { instanceId: instance.id }
}

function parseModrinthRequest(raw: unknown): ModrinthInstallRequest {
  if (!raw || typeof raw !== 'object') throw new Error('无效的整合包请求')
  const value = raw as Record<string, unknown>
  const projectId =
    typeof value.projectId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.projectId)
      ? value.projectId
      : null
  if (!projectId) throw new Error('无效的整合包标识')
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 160) : ''
  if (!title) throw new Error('整合包名称不能为空')
  let iconUrl: string | null = null
  if (typeof value.iconUrl === 'string' && value.iconUrl.trim()) {
    try {
      const url = new URL(value.iconUrl)
      if (url.protocol === 'https:') iconUrl = url.toString()
    } catch {
      iconUrl = null
    }
  }
  const summary = typeof value.summary === 'string' ? value.summary.trim().slice(0, 600) : ''
  return { projectId, title, iconUrl, summary }
}

function registerIpc(): void {
  ipcMain.handle('window:minimize', () => mainWindow?.minimize())
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle('window:close', () => mainWindow?.close())
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false)

  ipcMain.handle('app:info', () => {
    const settings = getSettings()
    return {
      name: '风信启动器',
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      totalMemoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
      gameDir: settings.gameDir,
      configDir: getConfigDir(),
      logDir: getLogDir()
    }
  })

  ipcMain.handle('app:open-external', async (_event, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('无效的链接')
    await shell.openExternal(url)
  })

  ipcMain.handle('app:open-path', async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) throw new Error('无效的路径')
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
  })

  ipcMain.handle('app:reveal-path', (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) throw new Error('无效的路径')
    shell.showItemInFolder(path)
  })

  ipcMain.handle('app:pick-directory', async (_event, title?: unknown, defaultPath?: unknown) => {
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: typeof title === 'string' ? title : '选择文件夹',
      defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })

  ipcMain.handle('app:pick-file', async (_event, title?: unknown, filters?: unknown) => {
    if (!mainWindow) return null
    const safeFilters = Array.isArray(filters)
      ? (filters as FileFilter[]).filter(
          (filter) => filter && typeof filter.name === 'string' && Array.isArray(filter.extensions)
        )
      : undefined
    const result = await dialog.showOpenDialog(mainWindow, {
      title: typeof title === 'string' ? title : '选择文件',
      properties: ['openFile'],
      filters: safeFilters
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })

  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:update', async (_event, patch: unknown) => {
    if (!patch || typeof patch !== 'object') throw new Error('无效的设置')
    const next = { ...(patch as Partial<LauncherSettings>) }
    if (next.gameDir !== undefined) {
      if (typeof next.gameDir !== 'string' || !next.gameDir.trim()) throw new Error('游戏目录不能为空')
      if (!isAbsolute(next.gameDir)) throw new Error('游戏目录必须是绝对路径')
      next.gameDir = normalize(resolve(next.gameDir))
    }
    if (next.externalLauncherPath !== undefined && next.externalLauncherPath !== null) {
      if (typeof next.externalLauncherPath !== 'string' || !next.externalLauncherPath.trim()) {
        next.externalLauncherPath = null
      } else {
        const raw = next.externalLauncherPath.trim()
        if (!isAbsolute(raw) || !/\.exe$/i.test(raw)) throw new Error('外部启动器必须是 .exe 绝对路径')
        next.externalLauncherPath = normalize(resolve(raw))
      }
    }
    if (next.javaPath !== undefined && next.javaPath !== null) {
      if (typeof next.javaPath !== 'string') throw new Error('无效的 Java 路径')
      next.javaPath = next.javaPath.trim() || null
    }
    const before = getSettings()
    const settings = await updateSettings(next)
    if (before.gameDir !== settings.gameDir) {
      clearJavaCache()
      invalidateVersionCache()
    }
    if (before.javaPath !== settings.javaPath) clearJavaCache()
    return settings
  })

  ipcMain.handle('auth:list', () => accountsPayload())
  ipcMain.handle('auth:add-offline', async (_event, name: unknown) => {
    if (typeof name !== 'string') throw new Error('无效的用户名')
    return addOfflineAccount(name)
  })
  ipcMain.handle('auth:set-active', async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('无效的账户')
    return activateAccount(id)
  })
  ipcMain.handle('auth:remove', async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('无效的账户')
    return deleteAccount(id)
  })
  ipcMain.handle('auth:ms-start', async (_event, clientId: unknown) => {
    return startMicrosoftLogin(typeof clientId === 'string' ? clientId : undefined)
  })
  ipcMain.handle('auth:ms-poll', async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string') throw new Error('无效的登录会话')
    return pollMicrosoftLogin(sessionId)
  })
  ipcMain.handle('auth:ms-cancel', async (_event, sessionId: unknown) => {
    if (typeof sessionId === 'string') cancelMicrosoftLogin(sessionId)
  })

  ipcMain.handle('versions:installed', async () => {
    return listInstalledVersions(getSettings().gameDir)
  })

  ipcMain.handle('versions:manifest', async (_event, source?: unknown) => {
    const selected = requireSource(source) ?? getSettings().source
    const manifest = await getVersionManifest(selected)
    return versionView(manifest, selected)
  })

  ipcMain.handle('versions:install', async (_event, rawId: unknown) => {
    const versionId = requireVersionId(rawId)
    const settings = getSettings()
    await fs.mkdir(settings.gameDir, { recursive: true })
    const running = taskManager.findRunning('install', versionId)
    if (running) return running
    return taskManager.start({
      kind: 'install',
      title: `安装 Minecraft ${versionId}`,
      versionId,
      run: async ({ signal, progress }) => {
        await installVanillaVersion({
          gameDir: settings.gameDir,
          versionId,
          source: settings.source,
          concurrency: settings.downloadConcurrency,
          signal,
          onProgress: progress
        })
        invalidateVersionCache(settings.gameDir)
        await updateSettings({ lastVersionId: versionId }).catch(() => undefined)
      }
    })
  })

  ipcMain.handle('versions:remove', async (_event, rawId: unknown) => {
    const versionId = requireVersionId(rawId)
    const state = getLaunchState()
    if (state.versionId === versionId && isGameActive()) throw new Error('该版本正在运行，无法删除')
    const usedBy = (await listInstances()).find(
      (instance) => instance.gameVersion === versionId || instance.versionId === versionId
    )
    if (usedBy) {
      throw new Error(`该版本正被实例「${usedBy.name}」使用，请先删除这个实例`)
    }
    const settings = getSettings()
    await removeVersionFolder(settings.gameDir, versionId)
    if (settings.lastVersionId === versionId) {
      await updateSettings({ lastVersionId: null })
    }
  })

  ipcMain.handle('versions:open-folder', async (_event, rawId: unknown) => {
    const versionId = requireVersionId(rawId)
    const folder = join(getSettings().gameDir, 'versions', versionId)
    if (!existsSync(folder)) throw new Error('版本文件夹不存在')
    const error = await shell.openPath(folder)
    if (error) throw new Error(error)
  })

  ipcMain.handle('instances:list', () => listInstances())

  ipcMain.handle('instances:import-file', async () => {
    if (!mainWindow) return null
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '导入 Modrinth 整合包',
      properties: ['openFile'],
      filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack'] }]
    })
    if (picked.canceled || !picked.filePaths[0]) return null
    const archivePath = picked.filePaths[0]
    if (!/\.mrpack$/i.test(archivePath)) throw new Error('请选择 .mrpack 整合包文件')
    const settings = getSettings()
    const label = basename(archivePath).replace(/\.mrpack$/i, '').slice(0, 80) || '本地整合包'
    return taskManager.start({
      kind: 'modpack',
      title: `导入整合包 ${label}`,
      run: async ({ signal, progress }) => {
        const result = await importModpack({
          archivePath,
          displayName: label,
          source: 'local',
          gameDir: settings.gameDir,
          downloadSource: settings.source,
          concurrency: settings.downloadConcurrency,
          signal,
          onProgress: progress
        })
        return finalizeModpack(result.instance)
      }
    })
  })

  ipcMain.handle('instances:install-modrinth', async (_event, rawRequest: unknown) => {
    const request = parseModrinthRequest(rawRequest)
    const running = taskManager
      .list()
      .find(
        (task) =>
          task.status === 'running' &&
          task.kind === 'modpack' &&
          task.projectId === request.projectId
      )
    if (running) return running

    const settings = getSettings()
    return taskManager.start({
      kind: 'modpack',
      title: `安装整合包 ${request.title}`,
      projectId: request.projectId,
      run: async ({ signal, progress }) => {
        const selection = await pickModpackVersion(request.projectId, signal)
        progress({
          stage: `准备 ${selection.versionNumber}`,
          percent: 1,
          detail: { current: 0, total: 0, bytesDone: 0, bytesTotal: 0, speed: 0 }
        })
        const tempDir = join(app.getPath('temp'), 'windletter-modpacks')
        let downloaded = 0
        const archivePath = await downloadModpackArchive(
          selection,
          tempDir,
          signal,
          (bytes) => {
            downloaded += bytes
            progress({
              stage: `下载 ${selection.file.filename}`,
              percent: 2,
              detail: {
                current: 0,
                total: 1,
                bytesDone: downloaded,
                bytesTotal: selection.file.size ?? 0,
                speed: 0
              }
            })
          }
        )
        try {
          const result = await importModpack({
            archivePath,
            displayName: request.title,
            summary: request.summary,
            iconUrl: request.iconUrl,
            source: 'modrinth',
            projectId: request.projectId,
            gameDir: settings.gameDir,
            downloadSource: settings.source,
            concurrency: settings.downloadConcurrency,
            signal,
            onProgress: progress
          })
          return finalizeModpack(result.instance)
        } finally {
          await fs.rm(archivePath, { force: true }).catch(() => undefined)
        }
      }
    })
  })

  ipcMain.handle('instances:remove', async (_event, rawId: unknown) => {
    const id = requireInstanceId(rawId)
    const launch = getLaunchState()
    if (launch.instanceId === id && isGameActive()) throw new Error('该实例正在运行，无法删除')
    const instance = await getInstance(id)
    await deleteInstance(id)
    if (getSettings().lastInstanceId === id) {
      await updateSettings({ lastInstanceId: null, lastVersionId: instance.gameVersion }).catch(
        () => undefined
      )
    }
    if (instance.loader !== 'vanilla') {
      const remaining = await listInstances()
      if (!remaining.some((item) => item.versionId === instance.versionId)) {
        await removeVersionFolder(getSettings().gameDir, instance.versionId).catch(() => undefined)
      }
    }
  })

  ipcMain.handle('instances:open-folder', async (_event, rawId: unknown) => {
    const id = requireInstanceId(rawId)
    await getInstance(id)
    const folder = getInstanceMinecraftDir(id)
    await fs.mkdir(folder, { recursive: true })
    const error = await shell.openPath(folder)
    if (error) throw new Error(error)
  })

  ipcMain.handle('instances:launch', async (_event, rawId: unknown) => {
    const id = requireInstanceId(rawId)
    const instance = await getInstance(id)
    await launchGame(instance.versionId, instance.id)
  })

  ipcMain.handle('modrinth:search', async (_event, rawQuery: unknown, rawOffset: unknown) => {
    const query = typeof rawQuery === 'string' ? rawQuery.slice(0, 100) : ''
    const offset =
      typeof rawOffset === 'number' && Number.isFinite(rawOffset)
        ? Math.max(0, Math.min(5000, Math.round(rawOffset)))
        : 0
    return searchModpacks(query, offset)
  })

  ipcMain.handle('java:detect', async (_event, refresh: unknown) => {
    const settings = getSettings()
    return detectJava(settings.gameDir, settings.javaPath, refresh === true)
  })

  ipcMain.handle('java:download-for-version', async (_event, rawId: unknown) => {
    const versionId = requireVersionId(rawId)
    const running = taskManager.findRunning('java', versionId)
    if (running) return running
    const settings = getSettings()
    const resolved = await resolveVersion(settings.gameDir, versionId)
    const requiredMajor = resolved.json.javaVersion?.majorVersion ?? null
    const component = resolved.json.javaVersion?.component
    return taskManager.start({
      kind: 'java',
      title: `补齐 Java ${requiredMajor ?? ''} 运行时`,
      versionId,
      run: async ({ signal, progress }) => {
        if (!requiredMajor) throw new Error('该版本未声明需要的 Java 版本')
        const installed = await detectJava(settings.gameDir, settings.javaPath)
        const chosen = chooseJava(installed, requiredMajor, settings.javaPath)
        if (chosen) {
          progress({
            stage: 'Java 已就绪',
            percent: 100,
            detail: { current: 1, total: 1, bytesDone: 0, bytesTotal: 0, speed: 0 }
          })
          return
        }
        await ensureJavaForVersion({
          gameDir: settings.gameDir,
          settings: { ...settings, autoJava: true },
          requiredMajor,
          preferredComponent: component,
          source: settings.source,
          signal,
          onProgress: progress
        })
        clearJavaCache()
      }
    })
  })

  ipcMain.handle('launch:start', async (_event, rawId: unknown) => {
    const versionId = requireVersionId(rawId)
    await launchGame(versionId)
  })
  ipcMain.handle('launch:cancel', () => cancelLaunch())
  ipcMain.handle('launch:stop', () => stopGame())
  ipcMain.handle('launch:get-state', () => getLaunchState())
  ipcMain.handle('launch:get-logs', () => getLaunchLogs())

  ipcMain.handle('tasks:list', () => taskManager.list())
  ipcMain.handle('tasks:cancel', (_event, id: unknown) => {
    if (typeof id === 'string') taskManager.cancel(id)
  })

  ipcMain.handle('logs:open-folder', async () => {
    await fs.mkdir(getLogDir(), { recursive: true })
    const error = await shell.openPath(getLogDir())
    if (error) throw new Error(error)
  })
  ipcMain.handle('logs:latest-path', async () => latestLogFile())
  ipcMain.handle('logs:read-latest', async () => {
    const path = await latestLogFile()
    if (!path) return ''
    try {
      const text = await fs.readFile(path, 'utf8')
      return text.length > 500_000 ? text.slice(-500_000) : text
    } catch {
      return ''
    }
  })
}

function createWindow(): void {
  const platformBackground = nativeTheme.shouldUseDarkColors ? '#181d23' : '#edf1f5'
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 980,
    minHeight: 660,
    show: false,
    frame: false,
    backgroundColor: platformBackground,
    hasShadow: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  mainWindow = win
  allowClose = false

  win.once('ready-to-show', () => win.show())
  win.on('maximize', () => send('window:maximized', true))
  win.on('unmaximize', () => send('window:maximized', false))
  win.on('closed', () => {
    mainWindow = null
  })

  win.on('close', (event) => {
    if (allowClose || !isGameActive()) return
    event.preventDefault()
    void dialog
      .showMessageBox(win, {
        type: 'question',
        title: '游戏正在运行',
        message: 'Minecraft 仍在运行。退出启动器不会结束游戏。',
        buttons: ['最小化到任务栏', '退出启动器', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true
      })
      .then(({ response }) => {
        if (response === 0) win.minimize()
        else if (response === 1) {
          allowClose = true
          win.close()
        }
      })
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault()
  })
  win.webContents.on('before-input-event', (event, input) => {
    if (!app.isPackaged && input.key === 'F12' && input.type === 'keyDown') {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})

app.whenReady().then(async () => {
  await loadConfig()
  await ensureDirs()
  setContentCacheDir(join(getCacheDir(), 'objects'))
  Menu.setApplicationMenu(null)

  taskManager.setListener((task) => send('tasks:update', task))
  setAccountNotifier((payload) => send('auth:changed', payload))
  setLauncherEvents({
    onState: (state) => send('launch:state', state),
    onLog: (line) => send('launch:log', line),
    onGameStarted: () => {
      if (getSettings().hideAfterLaunch) mainWindow?.minimize()
    }
  })

  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
