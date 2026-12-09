import { useSyncExternalStore } from 'react'
import type {
  TranslationFileView,
  TranslationGlossaryEntry,
  TranslationScanResult,
  TranslationSegmentView
} from '@shared/types'
import { useLauncher } from '../store'
import { buildGlossaryIndex, selectRelevantGlossary } from './glossary'

export interface TranslationActiveBatch {
  id: number
  files: string[]
  items: number
  chars: number
  startedAt: number
}

export interface TranslationSessionState {
  instanceId: string | null
  scan: TranslationScanResult | null
  fileIds: string[]
  translations: Record<string, string>
  failed: string[]
  failureReasons: Record<string, string>
  busy: boolean
  progress: { done: number; total: number }
  phase: 'select' | 'review' | 'applied'
  warnings: string[]
  model: string
  sentBytes: number
  cached: number
  cacheHits: number
  glossaryHits: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  usageReported: boolean
  etaMs: number
  error: string
  totalChars: number
  doneChars: number
  startedAt: number
  activeBatches: TranslationActiveBatch[]
  batchTotal: number
  batchDone: number
  concurrency: number
}

const initial: TranslationSessionState = {
  instanceId: null,
  scan: null,
  fileIds: [],
  translations: {},
  failed: [],
  failureReasons: {},
  busy: false,
  progress: { done: 0, total: 0 },
  phase: 'select',
  warnings: [],
  model: '',
  sentBytes: 0,
  cached: 0,
  cacheHits: 0,
  glossaryHits: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  usageReported: false,
  etaMs: 0,
  error: '',
  totalChars: 0,
  doneChars: 0,
  startedAt: 0,
  activeBatches: [],
  batchTotal: 0,
  batchDone: 0,
  concurrency: 8
}

let snapshot: TranslationSessionState = initial
const listeners = new Set<() => void>()
let cancelRequested = false
let generation = 0

function set(patch: Partial<TranslationSessionState>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

export function subscribeTranslationSession(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getTranslationSessionSnapshot(): TranslationSessionState {
  return snapshot
}

export function useTranslationSession(): TranslationSessionState {
  return useSyncExternalStore(
    subscribeTranslationSession,
    getTranslationSessionSnapshot,
    getTranslationSessionSnapshot
  )
}

function chunkItems(
  segments: TranslationSegmentView[],
  maxItems = 24,
  maxChars = 5200
): TranslationSegmentView[][] {
  const batches: TranslationSegmentView[][] = []
  let batch: TranslationSegmentView[] = []
  let chars = 0
  for (const segment of segments) {
    if (
      batch.length >= maxItems ||
      (batch.length > 0 && chars + segment.source.length > maxChars)
    ) {
      batches.push(batch)
      batch = []
      chars = 0
    }
    batch.push(segment)
    chars += segment.source.length
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}

function segmentsOf(
  scan: TranslationScanResult,
  fileIds: string[],
  failedOnly: boolean
): TranslationSegmentView[] {
  const selected = new Set(fileIds)
  const failed = new Set(snapshot.failed)
  return scan.files
    .filter((file) => selected.has(file.id))
    .flatMap((file) => file.segments)
    .filter((segment) =>
      failedOnly ? failed.has(segment.id) : !snapshot.translations[segment.id] && !failed.has(segment.id)
    )
}

function normalizePhrase(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim()
}

// A glossary target is only safe to apply verbatim when the source carries no
// placeholders/ids/numbers that the target must echo.
function hasProtected(value: string): boolean {
  return /[\d%{}§\r\n]|https?:\/\//i.test(value)
}

function isFatalTranslationError(message: string): boolean {
  return /401|403|404|未授权|API\s*key|没有启用|请先填写|无效的翻译请求/i.test(message)
}

let lastRunOptions: {
  instanceId: string
  scan: TranslationScanResult
  fileIds: string[]
  glossary: TranslationGlossaryEntry[]
} | null = null

async function run(
  instanceId: string,
  scan: TranslationScanResult,
  fileIds: string[],
  glossary: TranslationGlossaryEntry[],
  retryOnly: boolean
): Promise<void> {
  if (snapshot.busy) return
  lastRunOptions = { instanceId, scan, fileIds, glossary }
  const currentGeneration = ++generation
  cancelRequested = false
  const existingTranslations =
    snapshot.instanceId === instanceId ? { ...snapshot.translations } : {}
  const existingFailed =
    snapshot.instanceId === instanceId ? new Set(snapshot.failed) : new Set<string>()
  const existingReasons =
    snapshot.instanceId === instanceId ? { ...snapshot.failureReasons } : {}
  const pendingBase = segmentsOf(scan, fileIds, retryOnly)
  if (pendingBase.length === 0) {
    set({
      instanceId,
      scan,
      fileIds,
      translations: existingTranslations,
      failed: [...existingFailed],
      failureReasons: existingReasons,
      busy: false,
      phase: 'review',
      progress: { done: 0, total: 0 },
      cached: 0,
      cacheHits: 0,
      glossaryHits: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      usageReported: false,
      etaMs: 0,
      error: ''
    })
    return
  }
  const pending = retryOnly
    ? pendingBase
    : pendingBase.filter((segment) => !existingFailed.has(segment.id))
  if (pending.length === 0) {
    set({
      instanceId,
      scan,
      fileIds,
      translations: existingTranslations,
      failed: [...existingFailed],
      failureReasons: existingReasons,
      busy: false,
      phase: 'review',
      progress: { done: 0, total: 0 },
      cached: 0,
      cacheHits: 0,
      glossaryHits: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      usageReported: false,
      etaMs: 0,
      error: ''
    })
    return
  }

  set({
    instanceId,
    scan,
    fileIds,
    translations: existingTranslations,
    failed: [...existingFailed],
    failureReasons: existingReasons,
    busy: true,
    phase: 'select',
    progress: { done: 0, total: pending.length },
    warnings: [],
    model: '',
    sentBytes: 0,
    cached: 0,
    cacheHits: 0,
    glossaryHits: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    usageReported: false,
    etaMs: 0,
    error: '',
    totalChars: pending.reduce((sum, segment) => sum + segment.source.length, 0),
    doneChars: 0,
    startedAt: Date.now(),
    activeBatches: [],
    batchTotal: 0,
    batchDone: 0,
    concurrency: 8
  })

  const translations = existingTranslations
  const failed = new Set(existingFailed)
  const failureReasons = existingReasons
  const warnings: string[] = []
  const total = pending.length
  const totalChars = pending.reduce((sum, segment) => sum + segment.source.length, 0)
  let done = 0
  let doneChars = 0
  let cached = 0
  let cacheHits = 0
  let glossaryHits = 0
  let promptTokens = 0
  let completionTokens = 0
  let totalTokens = 0
  let usageReported = false
  let etaMs = 0
  let bytes = 0
  let model = ''
  let stopped = false
  const startedAt = Date.now()
  const activeBatchMap = new Map<number, TranslationActiveBatch>()
  let batchDone = 0
  let batchTotal = 0
  const live = (): Partial<TranslationSessionState> => ({
    totalChars,
    doneChars,
    startedAt,
    failureReasons: { ...failureReasons },
    cacheHits,
    glossaryHits,
    promptTokens,
    completionTokens,
    totalTokens,
    usageReported,
    activeBatches: [...activeBatchMap.values()],
    batchTotal,
    batchDone,
    concurrency: 8
  })
  const cacheModel = scan.aiModel || 'default'
  const refreshEta = (): void => {
    const elapsed = Date.now() - startedAt
    etaMs =
      doneChars > 0 && totalChars > doneChars
        ? Math.round((elapsed / doneChars) * (totalChars - doneChars))
        : 0
  }
  const glossaryIndex = buildGlossaryIndex(glossary)

  // 1) exact glossary hits and strings with nothing to translate: no AI needed
  const remaining: TranslationSegmentView[] = []
  for (const segment of pending) {
    const source = segment.source
    const translatable =
      /[A-Za-z]/.test(source) && !/^\s*(https?:\/\/|www\.)/i.test(source)
    if (!translatable) {
      translations[segment.id] = source
      failed.delete(segment.id)
      delete failureReasons[segment.id]
      done += 1
      doneChars += source.length
      continue
    }
    const entry = glossaryIndex.entries.get(normalizePhrase(segment.source))
    if (entry && !hasProtected(segment.source)) {
      translations[segment.id] = entry.target
      failed.delete(segment.id)
      delete failureReasons[segment.id]
      done += 1
      doneChars += segment.source.length
      cached += 1
      glossaryHits += 1
    } else {
      remaining.push(segment)
    }
  }

  // 2) dedupe identical source strings for the rest
  const groups = new Map<string, TranslationSegmentView[]>()
  for (const segment of remaining) {
    const list = groups.get(segment.source)
    if (list) list.push(segment)
    else groups.set(segment.source, [segment])
  }

  // 3) persistent cache lookup (cross-session / cross-instance)
  const uniqueTexts = [...groups.keys()]
  for (let start = 0; start < uniqueTexts.length; start += 4000) {
    if (generation !== currentGeneration) return
    const chunk = uniqueTexts.slice(start, start + 4000)
    let hits: Record<string, string> = {}
    try {
      hits = await window.ccl.translation.cacheGet({ model: cacheModel, texts: chunk })
    } catch {
      hits = {}
    }
    for (const [text, translated] of Object.entries(hits)) {
      const list = groups.get(text)
      if (!list || !translated) continue
      for (const segment of list) {
        translations[segment.id] = translated
        failed.delete(segment.id)
        delete failureReasons[segment.id]
        done += 1
        doneChars += segment.source.length
      }
      cached += list.length
      cacheHits += list.length
      groups.delete(text)
    }
    refreshEta()
    set({
      translations: { ...translations },
      failed: [...failed],
      progress: { done, total },
      cached,
      etaMs,
      ...live()
    })
  }

  if (done < total) {
    const reps = [...groups.values()].map((list) => list[0])
    // Retrying means the previous attempt was too hard for the model; send
    // smaller chunks so it is not forced into another split cascade.
    const batches = chunkItems(reps, retryOnly ? 8 : 24, retryOnly ? 2400 : 5200)
    // 8 路并发：每个批次自身已经去重，互不重叠；上游限流时首个错误会让队列停下。
    const concurrency = Math.min(8, batches.length)
    batchTotal = batches.length
    set({ batchTotal, concurrency: 8 })
    const emit = (force = false): void => {
      if (!force && Date.now() - lastEmit < 160) return
      lastEmit = Date.now()
      if (generation !== currentGeneration) return
      set({
        translations: { ...translations },
        failed: [...failed],
        progress: { done, total },
        warnings: [...new Set(warnings)].slice(0, 8),
        model,
        sentBytes: bytes,
        cached,
        etaMs,
        ...live()
      })
    }
    let cursor = 0
    let fatal = ''
    let consecutiveErrors = 0
    let lastEmit = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        if (fatal) return
        if (cancelRequested || generation !== currentGeneration) {
          stopped = true
          return
        }
        const index = cursor
        cursor += 1
        if (index >= batches.length) return
        const batch = batches[index]
        const active: TranslationActiveBatch = {
          id: index,
          files: [...new Set(batch.map((segment) => segment.fileId))],
          items: batch.length,
          chars: batch.reduce((sum, segment) => sum + segment.source.length, 0),
          startedAt: Date.now()
        }
        activeBatchMap.set(index, active)
        emit(true)
        try {
          const result = await window.ccl.translation.translate({
            instanceId,
            glossary: selectRelevantGlossary(
              glossaryIndex,
              batch.map((segment) => segment.source)
            ),
            items: batch.map((segment) => ({
              id: segment.id,
              text: segment.source,
              field: `${segment.fileId} · ${segment.field}`,
              kind: segment.kind
            }))
          })
          if (generation !== currentGeneration) return
          const byId = new Map(result.items.map((item) => [item.id, item.text]))
          const failureById = new Map((result.failures ?? []).map((item) => [item.id, item.reason]))
          const cacheItems: { text: string; translated: string }[] = []
          for (const rep of batch) {
            const list = groups.get(rep.source) ?? [rep]
            const text = byId.get(rep.id)
            if (!text) {
              const reason = failureById.get(rep.id) ?? '模型没有返回这一条译文'
              for (const segment of list) {
                failed.add(segment.id)
                failureReasons[segment.id] = reason
              }
              continue
            }
            for (const segment of list) {
              translations[segment.id] = text
              failed.delete(segment.id)
              delete failureReasons[segment.id]
              done += 1
              doneChars += segment.source.length
            }
            cacheItems.push({ text: rep.source, translated: text })
          }
          if (cacheItems.length > 0) {
            try {
              await window.ccl.translation.cachePut({ model: cacheModel, items: cacheItems })
            } catch {
              /* cache is best-effort */
            }
          }
          warnings.push(...result.warnings)
          bytes += result.sentBytes
          if (result.usage) {
            promptTokens += result.usage.promptTokens
            completionTokens += result.usage.completionTokens
            totalTokens += result.usage.totalTokens
            usageReported = true
          }
          if (result.model) model = result.model
          consecutiveErrors = 0
        } catch (cause) {
          if (generation !== currentGeneration) return
          const message = cause instanceof Error ? cause.message : '翻译请求失败'
          for (const rep of batch) {
            for (const segment of groups.get(rep.source) ?? [rep]) {
              failed.add(segment.id)
              failureReasons[segment.id] = message
            }
          }
          consecutiveErrors += 1
          warnings.push(`批次失败：${message}`)
          if (isFatalTranslationError(message) || consecutiveErrors >= 3) {
            fatal = message
            emit(true)
            return
          }
        } finally {
          activeBatchMap.delete(index)
          batchDone += 1
          refreshEta()
          emit()
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()))
    if (fatal) {
      if (generation !== currentGeneration) return
      set({
        translations: { ...translations },
        failed: [...failed],
        busy: false,
        phase: 'review',
        warnings: [...new Set(warnings)].slice(0, 8),
        model,
        sentBytes: bytes,
        cached,
        etaMs: 0,
        error: fatal,
        ...live()
      })
      useLauncher.getState().toast('error', '汉化翻译中断', fatal)
      return
    }
  }

  if (generation !== currentGeneration) return
  set({
    translations: { ...translations },
    failed: [...failed],
    busy: false,
    phase: 'review',
    progress: { done, total },
    warnings: [...new Set(warnings)].slice(0, 8),
    model,
    sentBytes: bytes,
    cached,
    etaMs: 0,
    error: '',
    ...live(),
    activeBatches: []
  })
  const translated = Object.keys(translations).length
  useLauncher
    .getState()
    .toast(
      stopped ? 'info' : failed.size > 0 ? 'info' : 'success',
      stopped ? '汉化翻译已暂停' : '汉化翻译完成',
      `${translated} 条已翻译${cached > 0 ? `（术语/缓存命中 ${cached} 条）` : ''}${
        failed.size > 0 ? `，${failed.size} 条保留原文` : ''
      }`
    )
}

export function startTranslationSession(options: {
  instanceId: string
  scan: TranslationScanResult
  fileIds: string[]
  glossary: TranslationGlossaryEntry[]
}): Promise<void> {
  return run(options.instanceId, options.scan, options.fileIds, options.glossary, false)
}

export function retryTranslationSession(options: {
  instanceId: string
  scan: TranslationScanResult
  fileIds: string[]
  glossary: TranslationGlossaryEntry[]
}): Promise<void> {
  return run(options.instanceId, options.scan, options.fileIds, options.glossary, true)
}

export function cancelTranslationSession(): void {
  cancelRequested = true
}

export function resetTranslationSession(): void {
  generation += 1
  cancelRequested = true
  snapshot = initial
  for (const listener of listeners) listener()
}

export function markTranslationSessionApplied(): void {
  set({ phase: 'applied', busy: false })
}

export function clearTranslationSessionError(): void {
  if (snapshot.error) set({ error: '' })
}

export function setTranslationSessionItem(id: string, text: string): void {
  if (!id || !text.trim()) return
  const nextReasons = { ...snapshot.failureReasons }
  delete nextReasons[id]
  set({
    translations: { ...snapshot.translations, [id]: text.trim() },
    failed: snapshot.failed.filter((item) => item !== id),
    failureReasons: nextReasons,
    phase: snapshot.phase === 'applied' ? 'review' : snapshot.phase
  })
}

export function translationFileById(
  fileId: string | null
): TranslationFileView | null {
  if (!fileId || !snapshot.scan) return null
  return snapshot.scan.files.find((file) => file.id === fileId) ?? null
}
export function resumeTranslationSession(): void {
  if (!lastRunOptions || snapshot.busy) return
  void run(
    lastRunOptions.instanceId,
    lastRunOptions.scan,
    lastRunOptions.fileIds,
    lastRunOptions.glossary,
    false
  )
}
