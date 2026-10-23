import { create } from 'zustand'
import type {
  AccountView,
  AccountsPayload,
  AppInfo,
  DownloadSource,
  InstanceSummary,
  InstalledVersion,
  JavaInfo,
  LaunchLogLine,
  LaunchState,
  LauncherSettings,
  ModrinthProjectView,
  TaskState,
  VersionManifestView
} from '@shared/types'
import { cleanError } from './lib/format'

export type PageKey = 'home' | 'instances' | 'downloads' | 'settings' | 'more'
export type ToastKind = 'success' | 'error' | 'info'
export type ConsoleTab = 'launch' | 'file'

export interface ToastItem {
  id: number
  kind: ToastKind
  title: string
  message?: string
}

const EMPTY_LAUNCH: LaunchState = {
  status: 'idle',
  message: '',
  progress: null,
  stage: null,
  versionId: null,
  instanceId: null,
  pid: null,
  startedAt: null,
  exitCode: null,
  error: null,
  speed: null
}

const EMPTY_ACCOUNTS: AccountsPayload = { accounts: [], activeId: null }

let toastSequence = 0
let initializing = false
let wired = false
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()
const taskTimers = new Map<string, ReturnType<typeof setTimeout>>()

function pickSelected(settings: LauncherSettings | null, installed: InstalledVersion[]): string | null {
  const ids = new Set(installed.map((version) => version.id))
  if (settings?.lastVersionId && ids.has(settings.lastVersionId)) return settings.lastVersionId
  return installed[0]?.id ?? null
}

function activeAccountOf(accounts: AccountsPayload): AccountView | null {
  return accounts.accounts.find((account) => account.id === accounts.activeId) ?? null
}

interface LauncherStore {
  booted: boolean
  bootError: string | null
  page: PageKey
  settings: LauncherSettings | null
  appInfo: AppInfo | null
  accounts: AccountsPayload
  installed: InstalledVersion[]
  installedLoading: boolean
  instances: InstanceSummary[]
  instancesLoading: boolean
  manifest: VersionManifestView | null
  manifestLoading: boolean
  manifestError: string | null
  javaList: JavaInfo[]
  javaLoading: boolean
  tasks: TaskState[]
  launch: LaunchState
  logs: LaunchLogLine[]
  consoleOpen: boolean
  consoleTab: ConsoleTab
  accountModalOpen: boolean
  versionPickerOpen: boolean
  selectedVersionId: string | null
  selectedInstanceId: string | null
  toasts: ToastItem[]
  maximized: boolean

  initialize: () => Promise<void>
  setPage: (page: PageKey) => void
  patchSettings: (patch: Partial<LauncherSettings>) => Promise<LauncherSettings | null>
  toast: (kind: ToastKind, title: string, message?: string) => void
  dismissToast: (id: number) => void

  refreshInstalled: () => Promise<InstalledVersion[]>
  refreshInstances: () => Promise<InstanceSummary[]>
  loadManifest: (force?: boolean) => Promise<void>
  refreshJava: (force?: boolean) => Promise<void>
  selectVersion: (id: string | null) => void
  selectInstance: (id: string | null) => void
  installVersion: (id: string) => Promise<void>
  importModpack: () => Promise<void>
  installModrinth: (project: ModrinthProjectView) => Promise<void>
  removeInstance: (id: string) => Promise<boolean>
  cancelTask: (id: string) => Promise<void>
  removeVersion: (id: string) => Promise<boolean>
  downloadJava: (versionId: string) => Promise<void>

  startLaunch: (versionId?: string) => Promise<void>
  startInstance: (id?: string) => Promise<void>
  cancelLaunch: () => Promise<void>
  stopGame: () => Promise<void>

  setAccountModalOpen: (open: boolean) => void
  setVersionPickerOpen: (open: boolean) => void
  openConsole: (tab?: ConsoleTab) => void
  closeConsole: () => void
  setConsoleTab: (tab: ConsoleTab) => void

  activeAccount: () => AccountView | null
  selectedVersion: () => InstalledVersion | null
  selectedInstance: () => InstanceSummary | null
  runningTaskFor: (versionId: string) => TaskState | null
}

export const useLauncher = create<LauncherStore>()((set, get) => ({
  booted: false,
  bootError: null,
  page: 'home',
  settings: null,
  appInfo: null,
  accounts: EMPTY_ACCOUNTS,
  installed: [],
  installedLoading: false,
  instances: [],
  instancesLoading: false,
  manifest: null,
  manifestLoading: false,
  manifestError: null,
  javaList: [],
  javaLoading: false,
  tasks: [],
  launch: EMPTY_LAUNCH,
  logs: [],
  consoleOpen: false,
  consoleTab: 'launch',
  accountModalOpen: false,
  versionPickerOpen: false,
  selectedVersionId: null,
  selectedInstanceId: null,
  toasts: [],
  maximized: false,

  initialize: async () => {
    if (initializing || get().booted) return
    initializing = true
    wireEvents(set, get)
    try {
      const settings = await window.ccl.settings.get()
      set({ settings, selectedVersionId: settings.lastVersionId })

      const [appInfo, accounts, installed, instances, tasks, launch, logs] = await Promise.all([
        window.ccl.app.info().catch(() => null),
        window.ccl.auth.list().catch(() => EMPTY_ACCOUNTS),
        window.ccl.versions.installed().catch(() => [] as InstalledVersion[]),
        window.ccl.instances.list().catch(() => [] as InstanceSummary[]),
        window.ccl.tasks.list().catch(() => [] as TaskState[]),
        window.ccl.launch.getState().catch(() => EMPTY_LAUNCH),
        window.ccl.launch.getLogs().catch(() => [] as LaunchLogLine[])
      ])
      const selectedInstanceId =
        settings.lastInstanceId && instances.some((instance) => instance.id === settings.lastInstanceId)
          ? settings.lastInstanceId
          : null
      const managedVersions = new Set(
        instances
          .filter((instance) => instance.loader !== 'vanilla')
          .map((instance) => instance.versionId)
      )
      const visibleInstalled = installed.filter((version) => !managedVersions.has(version.id))

      set({
        appInfo,
        accounts,
        installed,
        instances,
        tasks,
        launch,
        logs,
        selectedVersionId: pickSelected(settings, visibleInstalled),
        selectedInstanceId,
        booted: true,
        bootError: null
      })

      for (const task of tasks) {
        if (task.status !== 'running') scheduleTaskRemoval(task.id, set)
      }
      void get().loadManifest()
      void get().refreshJava()
    } catch (error) {
      set({ booted: true, bootError: cleanError(error) })
    } finally {
      initializing = false
    }
  },

  setPage: (page) => set({ page }),

  patchSettings: async (patch) => {
    const previous = get().settings
    if (!previous) return null
    set({ settings: { ...previous, ...patch } })
    try {
      const next = await window.ccl.settings.update(patch)
      set({ settings: next })
      return next
    } catch (error) {
      set({ settings: previous })
      get().toast('error', '设置未保存', cleanError(error))
      return null
    }
  },

  toast: (kind, title, message) => {
    const current = get().toasts
    if (current.some((item) => item.kind === kind && item.title === title && item.message === message)) {
      return
    }
    const item: ToastItem = { id: ++toastSequence, kind, title, message }
    set({ toasts: [...current, item].slice(-4) })
    const timer = setTimeout(
      () => {
        toastTimers.delete(item.id)
        set({ toasts: get().toasts.filter((toast) => toast.id !== item.id) })
      },
      kind === 'error' ? 6500 : 3800
    )
    toastTimers.set(item.id, timer)
  },

  dismissToast: (id) => {
    const timer = toastTimers.get(id)
    if (timer) clearTimeout(timer)
    toastTimers.delete(id)
    set({ toasts: get().toasts.filter((toast) => toast.id !== id) })
  },

  refreshInstalled: async () => {
    set({ installedLoading: true })
    try {
      const installed = await window.ccl.versions.installed()
      const managedVersions = new Set(
        get()
          .instances.filter((instance) => instance.loader !== 'vanilla')
          .map((instance) => instance.versionId)
      )
      const selectable = installed.filter((version) => !managedVersions.has(version.id))
      const current = get().selectedVersionId
      const last = get().settings?.lastVersionId ?? null
      const ids = new Set(selectable.map((version) => version.id))
      const selectedVersionId =
        current && ids.has(current) ? current : last && ids.has(last) ? last : (selectable[0]?.id ?? null)
      set({ installed, selectedVersionId, installedLoading: false })
      return installed
    } catch (error) {
      set({ installedLoading: false })
      get().toast('error', '无法读取已安装版本', cleanError(error))
      return get().installed
    }
  },

  refreshInstances: async () => {
    set({ instancesLoading: true })
    try {
      const instances = await window.ccl.instances.list()
      const current = get().selectedInstanceId
      const ids = new Set(instances.map((instance) => instance.id))
      set({
        instances,
        instancesLoading: false,
        selectedInstanceId: current && ids.has(current) ? current : null
      })
      return instances
    } catch (error) {
      set({ instancesLoading: false })
      get().toast('error', '无法读取实例列表', cleanError(error))
      return get().instances
    }
  },

  loadManifest: async (force = false) => {
    if (get().manifestLoading) return
    if (!force && get().manifest) return
    const settings = get().settings
    if (!settings) return
    set({ manifestLoading: true, manifestError: null })
    try {
      const manifest = await window.ccl.versions.manifest(settings.source)
      set({ manifest, manifestLoading: false })
    } catch (error) {
      set({ manifestLoading: false, manifestError: cleanError(error) })
    }
  },

  refreshJava: async (force = false) => {
    if (get().javaLoading) return
    set({ javaLoading: true })
    try {
      const javaList = await window.ccl.java.detect(force)
      set({ javaList, javaLoading: false })
    } catch {
      set({ javaLoading: false })
    }
  },

  selectVersion: (id) => {
    set({ selectedVersionId: id, selectedInstanceId: null })
    if (id) {
      void window.ccl.settings
        .update({ lastVersionId: id, lastInstanceId: null })
        .catch(() => undefined)
    }
  },

  selectInstance: (id) => {
    set({ selectedInstanceId: id })
    if (id) {
      void window.ccl.settings.update({ lastInstanceId: id }).catch(() => undefined)
    }
  },

  installVersion: async (id) => {
    try {
      const task = await window.ccl.versions.install(id)
      upsertTask(task, set, get)
      get().toast('info', `已加入下载队列：Minecraft ${id}`, '可在任务浮窗中查看进度')
    } catch (error) {
      get().toast('error', '无法开始安装', cleanError(error))
    }
  },

  importModpack: async () => {
    try {
      const task = await window.ccl.instances.importFile()
      if (!task) return
      upsertTask(task, set, get)
      get().toast('info', '已开始导入整合包', '原版、加载器与模组文件会在任务浮窗中依次准备')
    } catch (error) {
      get().toast('error', '无法导入整合包', cleanError(error))
    }
  },

  installModrinth: async (project) => {
    try {
      const task = await window.ccl.instances.installModrinth({
        projectId: project.projectId,
        title: project.title,
        iconUrl: project.iconUrl,
        summary: project.description
      })
      upsertTask(task, set, get)
      get().toast('info', `已加入安装队列：${project.title}`, '可在任务浮窗中查看进度')
    } catch (error) {
      get().toast('error', '无法安装整合包', cleanError(error))
    }
  },

  removeInstance: async (id) => {
    try {
      const wasSelected = get().selectedInstanceId === id
      await window.ccl.instances.remove(id)
      const remaining = await get().refreshInstances()
      if (wasSelected) {
        if (remaining.length) get().selectInstance(remaining[0].id)
        else get().selectInstance(null)
      }
      await get().refreshInstalled()
      get().toast('success', '实例已删除', '共享的游戏资源与运行库不会被删除')
      return true
    } catch (error) {
      get().toast('error', '无法删除实例', cleanError(error))
      return false
    }
  },

  cancelTask: async (id) => {
    try {
      await window.ccl.tasks.cancel(id)
    } catch (error) {
      get().toast('error', '无法取消任务', cleanError(error))
    }
  },

  removeVersion: async (id) => {
    try {
      await window.ccl.versions.remove(id)
      await get().refreshInstalled()
      if (get().settings?.lastVersionId === id) {
        void get().patchSettings({ lastVersionId: get().selectedVersionId })
      }
      get().toast('success', '版本已删除', `Minecraft ${id} 已从版本列表中移除`)
      return true
    } catch (error) {
      get().toast('error', '无法删除版本', cleanError(error))
      return false
    }
  },

  downloadJava: async (versionId) => {
    try {
      const task = await window.ccl.java.downloadForVersion(versionId)
      upsertTask(task, set, get)
      get().toast('info', '正在准备 Java 运行时', '任务完成后即可启动游戏')
    } catch (error) {
      get().toast('error', '无法下载 Java', cleanError(error))
    }
  },

  startLaunch: async (versionId) => {
    if (!versionId && get().selectedInstanceId) {
      await get().startInstance(get().selectedInstanceId ?? undefined)
      return
    }
    const target = versionId ?? get().selectedVersionId
    if (!target) {
      get().toast(
        'info',
        '还没有可启动的内容',
        get().instances.length
          ? '请选择一个实例，或前往下载页安装 Minecraft 版本'
          : '请先前往下载页安装一个 Minecraft 版本'
      )
      get().setPage(get().instances.length ? 'instances' : 'downloads')
      return
    }
    if (versionId && versionId !== get().selectedVersionId) get().selectVersion(versionId)
    try {
      await window.ccl.launch.start(target)
    } catch (error) {
      const message = cleanError(error)
      const state = get().launch
      if (state.status === 'error' && state.error === message) return
      get().toast('error', '启动失败', message)
    }
  },

  startInstance: async (id) => {
    const target = id ?? get().selectedInstanceId
    if (!target) {
      get().toast('info', '还没有选择实例', '请在实例页导入或安装一个整合包')
      get().setPage('instances')
      return
    }
    if (id && id !== get().selectedInstanceId) get().selectInstance(id)
    try {
      await window.ccl.instances.launch(target)
    } catch (error) {
      const message = cleanError(error)
      const state = get().launch
      if (state.status === 'error' && state.error === message) return
      get().toast('error', '启动失败', message)
    }
  },

  cancelLaunch: async () => {
    try {
      await window.ccl.launch.cancel()
    } catch (error) {
      get().toast('error', '无法取消启动', cleanError(error))
    }
  },

  stopGame: async () => {
    try {
      await window.ccl.launch.stop()
    } catch (error) {
      get().toast('error', '无法结束游戏', cleanError(error))
    }
  },

  setAccountModalOpen: (open) => set({ accountModalOpen: open }),
  setVersionPickerOpen: (open) => set({ versionPickerOpen: open }),

  openConsole: (tab = 'launch') => {
    set({ consoleOpen: true, consoleTab: tab })
    void window.ccl.launch
      .getLogs()
      .then((logs) => set({ logs }))
      .catch(() => undefined)
  },
  closeConsole: () => set({ consoleOpen: false }),
  setConsoleTab: (tab) => set({ consoleTab: tab }),

  activeAccount: () => activeAccountOf(get().accounts),
  selectedVersion: () => {
    const id = get().selectedVersionId
    return get().installed.find((version) => version.id === id) ?? null
  },
  selectedInstance: () => {
    const id = get().selectedInstanceId
    return get().instances.find((instance) => instance.id === id) ?? null
  },
  runningTaskFor: (versionId) => {
    return (
      get().tasks.find(
        (task) => task.versionId === versionId && task.kind === 'install' && task.status === 'running'
      ) ?? null
    )
  }
}))

function upsertTask(task: TaskState, set: SetState, get: () => LauncherStore): void {
  const existing = get().tasks
  const index = existing.findIndex((item) => item.id === task.id)
  const tasks = index >= 0
    ? existing.map((item) => (item.id === task.id ? task : item))
    : [...existing, task]
  const timer = taskTimers.get(task.id)
  if (timer) clearTimeout(timer)
  taskTimers.delete(task.id)
  set({ tasks })
  if (task.status !== 'running') scheduleTaskRemoval(task.id, set)
}

type SetState = (partial: Partial<LauncherStore> | ((state: LauncherStore) => Partial<LauncherStore>)) => void

function scheduleTaskRemoval(id: string, set: SetState): void {
  if (taskTimers.has(id)) return
  const timer = setTimeout(() => {
    taskTimers.delete(id)
    set((state) => ({ tasks: state.tasks.filter((task) => task.id !== id) }))
  }, 10_000)
  taskTimers.set(id, timer)
}

function wireEvents(set: SetState, get: () => LauncherStore): void {
  if (wired) return
  wired = true

  window.ccl.tasks.onUpdate((task) => {
    const previous = get().tasks.find((item) => item.id === task.id)
    upsertTask(task, set, get)

    if (task.status === 'done' && previous?.status !== 'done') {
      if (task.kind === 'install') {
        get().toast('success', '安装完成', `Minecraft ${task.versionId ?? ''} 已准备就绪`)
        void get().refreshInstalled().then(() => {
          if (task.versionId) get().selectVersion(task.versionId)
        })
      } else if (task.kind === 'java') {
        get().toast('success', 'Java 已就绪', '现在可以启动需要该运行时的版本了')
        void get().refreshJava(true)
      } else if (task.kind === 'modpack') {
        void get().refreshInstances().then((instances) => {
          const instance = task.instanceId
            ? instances.find((item) => item.id === task.instanceId)
            : null
          const name = instance?.name ?? task.title.replace(/^(安装|导入)整合包\s*/, '')
          get().toast('success', '整合包已就绪', `${name} 已添加到我的实例`)
          if (task.instanceId) get().selectInstance(task.instanceId)
          void get().refreshInstalled()
        })
      }
    }

    if (task.status === 'error' && previous?.status !== 'error') {
      const title =
        task.kind === 'install'
          ? '安装未完成'
          : task.kind === 'modpack'
            ? '整合包安装未完成'
            : 'Java 任务未完成'
      get().toast('error', title, task.error ?? task.message ?? '未知错误')
    }

    if (task.status === 'cancelled' && previous?.status !== 'cancelled') {
      get().toast('info', '任务已取消', task.title)
    }
  })

  window.ccl.launch.onState((state) => {
    const previous = get().launch
    if (state.status === 'preparing' && previous.status !== 'preparing' && previous.status !== 'starting') {
      set({ launch: state, logs: [] })
    } else {
      set({ launch: state })
    }

    if (state.status === 'error' && state.error && previous.error !== state.error) {
      get().toast('error', '启动失败', state.error)
    }
    if (state.status === 'running' && previous.status !== 'running') {
      const instance = state.instanceId
        ? get().instances.find((item) => item.id === state.instanceId)
        : null
      get().toast(
        'success',
        '游戏已启动',
        instance ? instance.name : state.versionId ? `Minecraft ${state.versionId}` : undefined
      )
    }
    if (state.status === 'exited' && previous.status !== 'exited') {
      if (state.exitCode === 0) {
        get().toast('info', '游戏已退出', state.message || '欢迎回来')
      } else {
        get().toast('error', '游戏异常退出', state.message || `退出代码 ${state.exitCode ?? '未知'}`)
        get().openConsole('launch')
      }
      void get().refreshInstalled()
      if (state.instanceId) void get().refreshInstances()
    }
  })

  window.ccl.launch.onLog((line) => {
    const logs = [...get().logs, line]
    set({ logs: logs.length > 2400 ? logs.slice(logs.length - 2400) : logs })
  })

  window.ccl.auth.onChanged((accounts) => set({ accounts }))

  window.ccl.window.onMaximizedChange((maximized) => {
    set({ maximized })
  })

  void window.ccl.window.isMaximized().then((maximized) => set({ maximized })).catch(() => undefined)
}
