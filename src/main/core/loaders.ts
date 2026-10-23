import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { InstanceLoader } from '../../shared/types'
import type { Library, VersionJson } from './mojangTypes'
import { runDownloadPool, type DownloadJob } from './downloadPool'
import { CancellationError, fetchJson } from './net'
import { emptyDetail, type TaskProgress } from './progress'
import { mainArtifact, safeJoin, writeFileAtomic } from './version'

const FABRIC_META = 'https://meta.fabricmc.net/v2'
const QUILT_META = 'https://meta.quiltmc.org/v3'
const SAFE_VERSION = /^[A-Za-z0-9._+\-]{1,128}$/
const SAFE_ID = /^[A-Za-z0-9._\-+]{1,100}$/

interface LoaderListEntry {
  loader?: {
    version?: string
    stable?: boolean
  }
}

export interface LoaderInstallOptions {
  gameDir: string
  gameVersion: string
  loader: Exclude<InstanceLoader, 'vanilla'>
  loaderVersion?: string | null
  concurrency: number
  signal: AbortSignal
  onProgress: TaskProgress
}

export interface LoaderInstallResult {
  versionId: string
  loader: Exclude<InstanceLoader, 'vanilla'>
  loaderVersion: string
}

function metaBase(loader: Exclude<InstanceLoader, 'vanilla'>): string {
  return loader === 'fabric' ? FABRIC_META : QUILT_META
}

function expectedProfileId(
  loader: Exclude<InstanceLoader, 'vanilla'>,
  loaderVersion: string,
  gameVersion: string
): string {
  return `${loader}-loader-${loaderVersion}-${gameVersion}`
}

async function resolveLoaderVersion(
  loader: Exclude<InstanceLoader, 'vanilla'>,
  gameVersion: string,
  requested: string | null | undefined,
  signal: AbortSignal
): Promise<string> {
  if (requested && SAFE_VERSION.test(requested)) return requested
  const url = `${metaBase(loader)}/versions/loader/${encodeURIComponent(gameVersion)}`
  const list = await fetchJson<LoaderListEntry[]>([url], { signal })
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`${loader === 'fabric' ? 'Fabric' : 'Quilt'} 没有适用于 ${gameVersion} 的加载器`)
  }
  const stable = list.find((entry) => entry.loader?.stable && entry.loader.version)
  const chosen = stable ?? list.find((entry) => entry.loader?.version)
  const version = chosen?.loader?.version
  if (!version || !SAFE_VERSION.test(version)) {
    throw new Error('无法确定加载器版本，请稍后重试')
  }
  return version
}

async function readExistingProfile(
  gameDir: string,
  versionId: string
): Promise<VersionJson | null> {
  try {
    const text = await fs.readFile(join(gameDir, 'versions', versionId, `${versionId}.json`), 'utf8')
    const json = JSON.parse(text) as VersionJson
    return json?.id === versionId && Array.isArray(json.libraries) ? json : null
  } catch {
    return null
  }
}

export async function installLoaderProfile(options: LoaderInstallOptions): Promise<LoaderInstallResult> {
  const { gameDir, gameVersion, loader, signal, onProgress } = options
  if (!SAFE_VERSION.test(gameVersion)) throw new Error('无效的 Minecraft 版本')
  const report = (stage: string, percent: number, detail = emptyDetail()) => {
    onProgress({ stage, percent: Math.max(0, Math.min(100, percent)), detail })
  }

  report('确定加载器版本', 3)
  const loaderVersion = await resolveLoaderVersion(loader, gameVersion, options.loaderVersion, signal)
  if (signal.aborted) throw new CancellationError()

  const fallbackId = expectedProfileId(loader, loaderVersion, gameVersion)
  let profile = await readExistingProfile(gameDir, fallbackId)
  let versionId = fallbackId

  if (!profile) {
    report('获取加载器配置', 10)
    const url = `${metaBase(loader)}/versions/loader/${encodeURIComponent(gameVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`
    const fetched = await fetchJson<VersionJson>([url], { signal })
    if (!fetched || !fetched.id || !SAFE_ID.test(fetched.id)) {
      throw new Error('加载器配置异常，无法安装')
    }
    if (!Array.isArray(fetched.libraries)) {
      throw new Error('加载器配置缺少运行库列表')
    }
    versionId = fetched.id
    profile = fetched
  }

  if (profile.inheritsFrom && profile.inheritsFrom !== gameVersion) {
    throw new Error(`加载器配置与原版版本不匹配（${profile.inheritsFrom} ≠ ${gameVersion}）`)
  }

  const versionDir = safeJoin(join(gameDir, 'versions'), versionId)
  await fs.mkdir(versionDir, { recursive: true })
  if (!(await readExistingProfile(gameDir, versionId))) {
    await writeFileAtomic(join(versionDir, `${versionId}.json`), JSON.stringify(profile, null, 2))
  }

  if (signal.aborted) throw new CancellationError()
  report('准备加载器运行库', 18)
  const librariesDir = join(gameDir, 'libraries')
  const jobs: DownloadJob[] = []
  for (const library of profile.libraries ?? []) {
    const artifact = mainArtifact(library as Library)
    if (!artifact) continue
    jobs.push({
      urls: [artifact.url],
      destination: safeJoin(librariesDir, artifact.path),
      sha1: artifact.sha1,
      size: artifact.size,
      label: library.name
    })
  }

  await runDownloadPool(jobs, {
    concurrency: options.concurrency,
    signal,
    onProgress: (detail) => {
      report('下载加载器运行库', 20 + (detail.total ? (detail.current / detail.total) * 75 : 75), detail)
    }
  })

  if (signal.aborted) throw new CancellationError()
  report('加载器安装完成', 100)
  return { versionId, loader, loaderVersion }
}
