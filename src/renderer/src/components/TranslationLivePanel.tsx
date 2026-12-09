import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Pause, Play, Radio } from 'lucide-react'
import type { TranslationSessionState } from '../lib/translationSession'
import {
  cancelTranslationSession,
  resumeTranslationSession
} from '../lib/translationSession'
import { classifyTranslationFailure } from '../lib/translationFailure'

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const remain = seconds % 60
  if (minutes < 60) return `${minutes} 分 ${remain} 秒`
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

function formatSpeed(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1)
}

export function TranslationLivePanel({ session }: { session: TranslationSessionState }) {
  const [open, setOpen] = useState(true)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    if (!session.busy) return
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [session.busy])

  const fileProgress = useMemo(() => {
    const selected = new Set(session.fileIds)
    const failed = new Set(session.failed)
    const activeFiles = new Set(session.activeBatches.flatMap((batch) => batch.files))
    const rows = (session.scan?.files ?? [])
      .filter((file) => selected.has(file.id) && file.segments.length > 0)
      .map((file) => {
        let translated = 0
        let failedCount = 0
        for (const segment of file.segments) {
          if (session.translations[segment.id]) translated += 1
          else if (failed.has(segment.id)) failedCount += 1
        }
        const total = file.segments.length
        let state: 'active' | 'partial' | 'queued' | 'done' | 'failed' = 'queued'
        if (translated >= total) state = 'done'
        else if (activeFiles.has(file.id)) state = 'active'
        else if (failedCount > 0) state = 'failed'
        else if (translated > 0) state = 'partial'
        return { file, translated, failed: failedCount, total, state }
      })
    const rank = { active: 0, partial: 1, failed: 2, queued: 3, done: 4 }
    rows.sort((left, right) => rank[left.state] - rank[right.state] || right.total - left.total)
    return rows
  }, [session.scan, session.fileIds, session.translations, session.failed, session.activeBatches])

  const failureSummary = useMemo(() => {
    const rows = new Map<string, { label: string; count: number; sample: string }>()
    for (const id of session.failed) {
      const reason = session.failureReasons[id]
      if (!reason) continue
      const { label } = classifyTranslationFailure(reason)
      const row = rows.get(label)
      if (row) row.count += 1
      else rows.set(label, { label, count: 1, sample: reason })
    }
    return [...rows.values()].sort((left, right) => right.count - left.count)
  }, [session.failed, session.failureReasons])

  const total = session.progress.total
  if (total <= 0) return null
  const done = session.progress.done
  const percent = Math.min(100, Math.round((done / total) * 100))
  const elapsed = session.busy && session.startedAt > 0 ? now - session.startedAt : 0
  const itemsPerSecond = elapsed > 0 ? done / (elapsed / 1000) : 0
  const charsPerSecond = elapsed > 0 ? session.doneChars / (elapsed / 1000) : 0
  const paused = !session.busy && done < total && !session.error
  const status = session.error
    ? '已中断'
    : session.busy
      ? '翻译中'
      : paused
        ? '已暂停'
        : '已完成'

  const fileById = new Map((session.scan?.files ?? []).map((file) => [file.id, file]))
  const activeRows = session.activeBatches.slice(0, 4)
  const visibleFiles = fileProgress.slice(0, 8)

  return (
    <section className={`translation-live ${session.busy ? 'is-busy' : ''}`}>
      <header className="translation-live-head">
        <span className="translation-live-title">
          <Radio size={13} className={session.busy ? 'is-live' : ''} />
          实时进度
          <strong>{percent}%</strong>
        </span>
        <span className={`translation-live-status is-${session.busy ? 'busy' : paused ? 'paused' : 'done'}`}>
          {status}
        </span>
        <span className="translation-live-headline">
          {done.toLocaleString('zh-CN')} / {total.toLocaleString('zh-CN')} 条
          {session.etaMs > 0 && session.busy ? ` · 剩余 ${formatDuration(session.etaMs)}` : ''}
        </span>
        <div className="translation-live-actions">
          {session.busy ? (
            <button
              type="button"
              className="button button--ghost button--sm"
              onClick={() => cancelTranslationSession()}
            >
              <Pause size={12} />
              暂停
            </button>
          ) : paused ? (
            <button
              type="button"
              className="button button--soft button--sm"
              onClick={() => resumeTranslationSession()}
            >
              <Play size={12} />
              继续
            </button>
          ) : null}
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
          >
            {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {open ? '收起' : '展开'}
          </button>
        </div>
      </header>

      <div className="translation-live-bar" aria-hidden="true">
        <i style={{ width: `${percent}%` }} />
      </div>

      {open && (
        <>
          <div className="translation-live-stats">
            <div>
              <span>已翻译</span>
              <b>
                {done.toLocaleString('zh-CN')} / {total.toLocaleString('zh-CN')}
              </b>
            </div>
            <div>
              <span>字符</span>
              <b>
                {session.doneChars.toLocaleString('zh-CN')} /{' '}
                {session.totalChars.toLocaleString('zh-CN')}
              </b>
            </div>
            <div>
              <span>速度</span>
              <b>
                {formatSpeed(itemsPerSecond)} 条/s · {formatSpeed(charsPerSecond)} 字/s
              </b>
            </div>
            <div>
              <span>请求</span>
              <b>
                {session.batchDone} / {session.batchTotal} 批 · 并发 {session.concurrency}
              </b>
            </div>
            <div title="持久缓存命中 / 本次总条目；术语命中另计">
              <span>缓存命中率</span>
              <b>
                {total > 0 ? Math.round((session.cacheHits / total) * 100) : 0}% ·{' '}
                {session.cacheHits.toLocaleString('zh-CN')} 条
              </b>
            </div>
            <div>
              <span>术语命中</span>
              <b>{session.glossaryHits.toLocaleString('zh-CN')} 条</b>
            </div>
            <div title="由服务商返回的 usage；缓存/术语命中不消耗 token">
              <span>Token（入 / 出）</span>
              <b>
                {session.usageReported
                  ? `${session.totalTokens.toLocaleString('zh-CN')}（${session.promptTokens.toLocaleString(
                      'zh-CN'
                    )} / ${session.completionTokens.toLocaleString('zh-CN')}）`
                  : '服务商未返回'}
              </b>
            </div>
            <div>
              <span>{session.busy ? '已用时间' : '模型'}</span>
              <b>{session.busy ? formatDuration(elapsed) : session.model || '—'}</b>
            </div>
          </div>

          <div className="translation-live-columns">
            <div className="translation-live-block">
              <div className="translation-live-block-head">
                <strong>正在请求</strong>
                <span>
                  {activeRows.length} / {session.concurrency} 路
                </span>
              </div>
              {activeRows.length === 0 ? (
                <div className="translation-live-empty">
                  {session.busy ? '等待下一批…' : '当前没有进行中的请求'}
                </div>
              ) : (
                <div className="translation-live-batches">
                  {activeRows.map((batch) => {
                    const names = batch.files
                      .map((id) => fileById.get(id)?.path.split('/').pop() ?? id)
                      .slice(0, 2)
                    return (
                      <div className="translation-live-batch" key={batch.id}>
                        <span className="translation-live-batch-id">#{batch.id + 1}</span>
                        <div>
                          <strong>{names.join(' / ') || '未知文件'}</strong>
                          <span>
                            {batch.items} 条 · {batch.chars.toLocaleString('zh-CN')} 字符 ·{' '}
                            {formatDuration(now - batch.startedAt)}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="translation-live-block">
              <div className="translation-live-block-head">
                <strong>文件进度</strong>
                <span>{fileProgress.length} 个文件</span>
              </div>
              <div className="translation-live-files">
                {visibleFiles.map((row) => (
                  <div className={`translation-live-file is-${row.state}`} key={row.file.id}>
                    <div className="translation-live-file-copy">
                      <strong>{row.file.path.split('/').pop()}</strong>
                      <span>{row.file.path}</span>
                    </div>
                    <div className="translation-live-file-meter">
                      <i
                        style={{
                          width: `${row.total > 0 ? Math.round((row.translated / row.total) * 100) : 0}%`
                        }}
                      />
                    </div>
                    <span className="translation-live-file-count">
                      {row.translated}/{row.total}
                      {row.failed > 0 ? ` · ${row.failed} 失败` : ''}
                    </span>
                    <span className={`translation-live-file-state is-${row.state}`}>
                      {row.state === 'active'
                        ? '请求中'
                        : row.state === 'done'
                          ? '完成'
                          : row.state === 'failed'
                            ? '待重试'
                            : row.state === 'partial'
                              ? '部分完成'
                              : '排队'}
                    </span>
                  </div>
                ))}
                {fileProgress.length > visibleFiles.length && (
                  <div className="translation-live-more">
                    还有 {fileProgress.length - visibleFiles.length} 个文件…
                  </div>
                )}
              </div>
            </div>
          </div>

          {failureSummary.length > 0 && (
            <div className="translation-live-failures">
              <strong>失败原因</strong>
              {failureSummary.map((row) => (
                <span key={row.label} title={row.sample}>
                  {row.label} · {row.count}
                </span>
              ))}
            </div>
          )}

          {session.warnings.length > 0 && (
            <div className="translation-live-warnings">
              {session.warnings.slice(-3).map((warning) => (
                <span key={warning}>{warning}</span>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}