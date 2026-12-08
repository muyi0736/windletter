import { useState } from 'react'
import { Copy, FileText, LifeBuoy, Play, Search, Server, Wrench } from 'lucide-react'
import type { AiFixAction } from '@shared/types'
import { useLauncher } from '../store'
import { cleanError } from '../lib/format'
import { copyText } from '../lib/clipboard'
import { Badge, Modal, Spinner, Switch } from './ui'

const severityLabel: Record<string, string> = {
  error: '错误',
  warning: '警告',
  info: '提示'
}

const confidenceLabel: Record<string, string> = {
  high: '高可信',
  medium: '中等可信',
  low: '待确认'
}

export function CrashAssistModal() {
  const view = useLauncher((state) => state.crashAssist)
  const close = useLauncher((state) => state.closeCrashAssist)
  const applyFix = useLauncher((state) => state.applyCrashFix)
  const toast = useLauncher((state) => state.toast)
  const relaunch = useLauncher((state) => state.relaunchFromCrash)
  const openDiagnosis = useLauncher((state) => state.openDiagnosis)
  const patchSettings = useLauncher((state) => state.patchSettings)
  const setPage = useLauncher((state) => state.setPage)
  const autoAssist = useLauncher((state) => state.settings?.crashAutoAssist !== false)
  const [busyAction, setBusyAction] = useState<AiFixAction | null>(null)
  const [relaunching, setRelaunching] = useState(false)

  if (!view) return null
  const hasJavaIssue = view.issues.some((issue) => issue.category === 'java')
  const changes = view.recentChanges
  const hasChanges = Boolean(
    changes && (changes.added.length > 0 || changes.changed.length > 0 || changes.removed.length > 0)
  )

  const runFix = async (action: AiFixAction) => {
    setBusyAction(action)
    try {
      await applyFix(action)
    } finally {
      setBusyAction(null)
    }
  }

  const runRelaunch = async (withServer: boolean) => {
    setRelaunching(true)
    try {
      await relaunch(withServer)
    } finally {
      setRelaunching(false)
    }
  }

  const copyDiagnosis = async (): Promise<void> => {
    const text = [
      `实例：${view.instanceName}`,
      `问题：${view.summary}`,
      view.crashFile ? `崩溃报告：${view.crashFile}` : '',
      ...view.issues.flatMap((issue) => [
        `- ${issue.title}：${issue.detail}${
          issue.modFiles.length > 0 ? `（涉及 ${issue.modFiles.join('、')}）` : ''
        }`,
        ...(issue.steps ?? []).map((step, index) => `  ${index + 1}. ${step}`)
      ]),
      view.crashExcerpt.length > 0
        ? `\n报告摘录：\n${view.crashExcerpt.join('\n')}`
        : ''
    ]
      .filter(Boolean)
      .join('\n')
    try {
      await copyText(text)
      toast('success', '已复制诊断信息')
    } catch (error) {
      toast('error', '复制失败', cleanError(error))
    }
  }

  const openCrashReport = async (): Promise<void> => {
    if (!view.crashPath) return
    try {
      await window.ccl.app.openPath(view.crashPath)
    } catch (error) {
      toast('error', '无法打开崩溃报告', cleanError(error))
    }
  }

  const searchIssue = (): void => {
    const keyword = view.issues[0]?.title ?? view.summary
    void window.ccl.app.openExternal(
      `https://www.bing.com/search?q=${encodeURIComponent(`${keyword} Minecraft 崩溃`)}`
    )
  }

  return (
    <Modal
      open
      onClose={close}
      title={view.kind === 'exit' ? '游戏崩溃了' : '游戏没能启动'}
      subtitle={`${view.instanceName}${view.exitCode != null ? ` · 退出代码 ${view.exitCode}` : ''}${
        view.crashAt ? ` · ${new Date(view.crashAt).toLocaleString('zh-CN')}` : ''
      }`}
      icon={<LifeBuoy size={18} />}
      size="md"
      footer={
        <div className="crash-assist-footer">
          <label className="crash-assist-auto">
            <Switch
              checked={!autoAssist}
              label="不再自动弹出"
              onChange={(checked) => {
                void patchSettings({ crashAutoAssist: !checked })
              }}
            />
            <span>不再自动弹出</span>
          </label>
          <div className="crash-assist-actions">
            <button type="button" className="button button--ghost" onClick={close}>
              关闭
            </button>
            {view.instanceId && (
              <button
                type="button"
                className="button button--ghost"
                onClick={() => {
                  openDiagnosis(view.instanceId)
                  close()
                }}
              >
                <Wrench size={13} />
                完整诊断
              </button>
            )}
            <button
              type="button"
              className="button button--soft"
              disabled={relaunching}
              onClick={() => void runRelaunch(false)}
            >
              {relaunching ? <Spinner size={13} /> : <Play size={13} />}
              重新启动
            </button>
            {view.lastServer && (
              <button
                type="button"
                className="button button--primary"
                disabled={relaunching}
                onClick={() => void runRelaunch(true)}
              >
                {relaunching ? <Spinner size={13} /> : <Server size={13} />}
                重启并回 {view.lastServer.name || view.lastServer.host}
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="crash-assist">
        <p className="crash-assist-summary">{view.summary}</p>

        <div className="crash-assist-tools">
          <button type="button" className="button button--ghost button--sm" onClick={() => void copyDiagnosis()}>
            <Copy size={12} />
            复制诊断信息
          </button>
          {view.crashPath && (
            <button
              type="button"
              className="button button--ghost button--sm"
              onClick={() => void openCrashReport()}
            >
              <FileText size={12} />
              打开崩溃报告
            </button>
          )}
          <button type="button" className="button button--ghost button--sm" onClick={searchIssue}>
            <Search size={12} />
            搜索这个问题
          </button>
        </div>

        {view.issues.length > 0 && (
          <ul className="crash-assist-issues">
            {view.issues.map((issue) => (
              <li key={issue.id} className={`crash-assist-issue is-${issue.severity}`}>
                <Badge tone={issue.severity === 'error' ? 'danger' : issue.severity === 'warning' ? 'warning' : 'neutral'}>
                  {severityLabel[issue.severity] ?? issue.severity}
                </Badge>
                <div>
                  <div className="crash-assist-issue-head">
                    <strong>{issue.title}</strong>
                    {issue.confidence && (
                      <span className={`crash-assist-confidence is-${issue.confidence}`}>
                        {confidenceLabel[issue.confidence] ?? issue.confidence}
                      </span>
                    )}
                  </div>
                  <small>{issue.detail}</small>
                  {issue.steps && issue.steps.length > 0 && (
                    <ol className="crash-assist-steps">
                      {issue.steps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  )}
                  {issue.modFiles.length > 0 && (
                    <div className="crash-assist-mods">
                      <span>涉及模组</span>
                      {issue.modFiles.map((file) => (
                        <code key={file}>{file}</code>
                      ))}
                    </div>
                  )}
                  {issue.evidence.length > 0 && (
                    <details className="crash-assist-evidence">
                      <summary>判断依据 · {issue.evidence.length} 行</summary>
                      <pre>{issue.evidence.join('\n')}</pre>
                    </details>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {hasChanges && changes && (
          <div className="crash-assist-changes">
            <strong>崩溃前的变化</strong>
            {changes.added.length > 0 && (
              <p>
                <span className="is-added">新增</span>
                {changes.added.slice(0, 6).join('、')}
              </p>
            )}
            {changes.changed.length > 0 && (
              <p>
                <span className="is-changed">替换</span>
                {changes.changed.slice(0, 6).join('、')}
              </p>
            )}
            {changes.removed.length > 0 && (
              <p>
                <span className="is-removed">移除</span>
                {changes.removed.slice(0, 6).join('、')}
              </p>
            )}
            <small>如果崩溃正好发生在这组变化之后，优先禁用新增/替换的模组验证。</small>
          </div>
        )}

        {view.actions.length > 0 && (
          <div className="crash-assist-fixes">
            <span className="crash-assist-fixes-title">一键修复（执行前会再次校验）</span>
            {view.actions.map((action) => (
              <button
                key={`${action.type}-${action.file ?? action.memoryMb}`}
                type="button"
                className="button button--soft crash-assist-fix"
                disabled={busyAction !== null || relaunching}
                onClick={() => void runFix(action)}
              >
                {busyAction === action ? <Spinner size={13} /> : <Wrench size={13} />}
                <span>{action.title}</span>
                <Badge tone={action.risk === 'low' ? 'success' : 'warning'}>
                  {action.risk === 'low' ? '低风险' : '中风险'}
                </Badge>
              </button>
            ))}
          </div>
        )}

        {hasJavaIssue && (
          <button
            type="button"
            className="button button--ghost crash-assist-java"
            onClick={() => {
              setPage('settings')
              close()
            }}
          >
            去 Java 设置查看推荐运行时
          </button>
        )}

        {view.crashExcerpt.length > 0 && (
          <details className="crash-assist-excerpt">
            <summary>
              崩溃报告摘录 · {view.crashFile ?? '日志'}
              <span>{view.crashExcerpt.length} 行</span>
            </summary>
            <pre>{view.crashExcerpt.join('\n')}</pre>
          </details>
        )}

        {view.issues.length === 0 && view.actions.length === 0 && (
          <p className="crash-assist-empty">
            本地诊断没有发现明确问题。可以打开完整诊断查看日志，或直接重新启动。
          </p>
        )}
      </div>
    </Modal>
  )
}