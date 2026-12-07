import { Pause, Play, Radio, SquareArrowOutUpRight } from 'lucide-react'
import { useTranslationSession, cancelTranslationSession, resumeTranslationSession } from '../lib/translationSession'
import { useLauncher } from '../store'

function formatEta(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const remain = seconds % 60
  return `${minutes} 分 ${remain} 秒`
}

export function TranslationMiniPanel() {
  const session = useTranslationSession()
  const modalOpen = useLauncher((state) => state.translationModalOpen)
  const setPage = useLauncher((state) => state.setPage)
  if (modalOpen || session.progress.total <= 0) return null
  const paused = !session.busy && !session.error && session.progress.done < session.progress.total
  if (!session.busy && !paused) return null
  const total = session.progress.total
  const done = session.progress.done
  const percent = Math.min(100, Math.round((done / total) * 100))
  const openDetail = (): void => {
    setPage('instances')
    window.setTimeout(() => window.dispatchEvent(
      new CustomEvent('ccl:translation-open', {
        detail: { instanceId: session.instanceId }
      })
    ), 120)
  }
  return (
    <aside className="translation-mini" aria-label="汉化实时进度">
      <div className="translation-mini-head">
        <Radio size={12} className="is-live" />
        <strong>{session.busy ? '汉化中' : '已暂停'}</strong>
        <span>{session.scan?.instanceName ?? '整合包'}</span>
        <b>{percent}%</b>
      </div>
      <div className="translation-mini-bar" aria-hidden="true">
        <i style={{ width: `${percent}%` }} />
      </div>
      <div className="translation-mini-meta">
        <span>
          {done.toLocaleString('zh-CN')} / {total.toLocaleString('zh-CN')} 条
        </span>
        <span>{session.etaMs > 0 ? `剩余 ${formatEta(session.etaMs)}` : '正在翻译'}</span>
        <span>{session.activeBatches.length} 路请求</span>
      </div>
      <div className="translation-mini-actions">
        <button type="button" className="button button--soft button--sm" onClick={openDetail}>
          <SquareArrowOutUpRight size={12} />
          详细信息
        </button>
        {session.busy ? (
          <button
            type="button"
            className="button button--ghost button--sm"
            onClick={() => cancelTranslationSession()}
          >
            <Pause size={12} />
            暂停
          </button>
        ) : (
          <button
            type="button"
            className="button button--soft button--sm"
            onClick={() => resumeTranslationSession()}
          >
            <Play size={12} />
            继续
          </button>
        )}
      </div>
    </aside>
  )
}
