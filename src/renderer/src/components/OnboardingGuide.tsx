import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  PackagePlus,
  Play,
  Sparkles,
  Users,
  Wrench,
  X
} from 'lucide-react'
import type { PageKey } from '../store'
import { useLauncher } from '../store'
import { Logo } from './visuals'

const STORAGE_KEY = 'ccl.onboarding.v2'
const CARD_W = 360

interface TourTarget {
  selector?: string
  text?: string
}

interface TourStep {
  kicker: string
  title: string
  body: string
  points?: string[]
  icon: typeof Sparkles
  page?: PageKey
  target?: TourTarget
  advanceOnClick?: boolean
}

const STEPS: TourStep[] = [
  {
    kicker: 'WELCOME',
    title: '花 1 分钟，走一遍真实操作',
    body: '这不是一张说明书：每一步都会高亮真实控件，部分步骤需要你点一下，走完就会用了。',
    points: ['点高亮处继续，或按「下一步」', '方向键切换，Esc 退出', '随时可在设置里重看'],
    icon: Sparkles
  },
  {
    kicker: 'STEP 01',
    title: '先进入「实例」',
    body: '整合包、原版实例、启动和内容管理都在这里。点一下高亮的「实例」。',
    points: ['一个实例 = 一个整合包或原版版本'],
    icon: PackagePlus,
    target: { selector: 'button[title="实例"]' },
    advanceOnClick: true
  },
  {
    kicker: 'STEP 02',
    title: '导入你的整合包',
    body: '把 .mrpack 或整合包 .zip 直接拖进窗口，或点「导入整合包」。这里不强制操作，看完按下一步。',
    points: ['支持一次拖入多个文件', '也可以去下载页安装整合包'],
    icon: FolderOpen,
    page: 'instances',
    target: { text: '导入整合包' }
  },
  {
    kicker: 'STEP 03',
    title: '一张卡就是一个实例',
    body: '卡片上能看到版本、加载器、模组数；右边的「启动」直接开游戏。',
    points: ['多开：不同实例可以同时运行', '启动前可以先做一次体检'],
    icon: Play,
    page: 'instances',
    target: { selector: '.instance-card' }
  },
  {
    kicker: 'STEP 04',
    title: '点开「更多」',
    body: '汉化、KubeJS 工作台、备份、服务端包工坊都收在这张卡的「更多」里。点一下高亮的按钮。',
    points: ['每张实例卡都有独立的更多菜单'],
    icon: Wrench,
    page: 'instances',
    target: { selector: '.instance-card .instance-more summary' },
    advanceOnClick: true
  },
  {
    kicker: 'STEP 05',
    title: '独有工具都在这里',
    body: '整合包汉化、KubeJS、存档/内容备份、服务端包、截图和目录。看完按下一步。',
    points: ['汉化支持术语表和预览 diff', '服务端包会自动排除仅客户端模组'],
    icon: Wrench,
    page: 'instances',
    target: { selector: '.instance-card .instance-more-menu' }
  },
  {
    kicker: 'STEP 06',
    title: '去「服务器」看看联机',
    body: '服务器中心能看在线状态、玩家数和实例绑定。点一下高亮的「服务器」。',
    points: ['支持绑定实例和直连上次服务器'],
    icon: Users,
    target: { selector: 'button[title="服务器"]' },
    advanceOnClick: true
  },
  {
    kicker: 'STEP 07',
    title: '最后去「设置」',
    body: '游戏目录、Java、内存、下载源都在设置里。点一下高亮的「设置」。',
    points: ['Java 与内存支持自动分配'],
    icon: FolderOpen,
    target: { selector: 'button[title="设置"]' },
    advanceOnClick: true
  },
  {
    kicker: 'STEP 08',
    title: 'AI 配置独立管理',
    body: '左侧「AI 配置」管理翻译和诊断共用的服务地址、模型和 Key；打开会自动拉取模型列表。',
    points: ['不启用 AI 也能本地使用全部功能'],
    icon: Sparkles,
    page: 'settings',
    target: { text: 'AI 配置' },
    advanceOnClick: true
  },
  {
    kicker: 'READY',
    title: '导览结束，可以开始了',
    body: '随时可以在 设置 → 启动器行为 → 使用指引 里重看。遇到问题先看故障医生。',
    points: ['更新前自动创建可运行快照', '整合包和启动器都能回滚'],
    icon: Check
  }
]

function visible(element: Element): boolean {
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function findTarget(target?: TourTarget): HTMLElement | null {
  if (!target) return null
  if (target.selector) {
    const element = document.querySelector(target.selector)
    if (element instanceof HTMLElement && visible(element)) return element
  }
  if (target.text) {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, summary, a, .settings-nav-item, .nav-item, .rhine-nav-item'
      )
    )
    const hit = candidates.find(
      (element) => (element.textContent ?? '').trim().includes(target.text!) && visible(element)
    )
    if (hit) return hit
  }
  return null
}

export function OnboardingGuide() {
  const setPage = useLauncher((state) => state.setPage)
  const page = useLauncher((state) => state.page)
  const [open, setOpen] = useState(false)
  const [stepIndex, setStepIndex] = useState(0)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight })

  useEffect(() => {
    if (localStorage.getItem(STORAGE_KEY) === 'done') return undefined
    const timer = setTimeout(() => setOpen(true), 700)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    const handler = () => {
      setStepIndex(0)
      setOpen(true)
    }
    window.addEventListener('ccl:onboarding', handler)
    return () => window.removeEventListener('ccl:onboarding', handler)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  const step = useMemo(() => STEPS[stepIndex], [stepIndex])

  useEffect(() => {
    if (!open) return
    if (step.page && page !== step.page) setPage(step.page)
  }, [open, step, page, setPage])

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    const tick = () => {
      if (cancelled) return
      const element = findTarget(step.target)
      setTarget(element)
      setRect(element ? element.getBoundingClientRect() : null)
    }
    tick()
    const timer = setInterval(tick, 250)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [open, step, page])

  useEffect(() => {
    if (!open) return undefined
    const onClick = (event: MouseEvent) => {
      if (!step.advanceOnClick || !target) return
      if (!target.contains(event.target as Node)) return
      window.setTimeout(() => setStepIndex((value) => Math.min(STEPS.length - 1, value + 1)), 260)
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [open, step, target])

  const finish = () => {
    localStorage.setItem(STORAGE_KEY, 'done')
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        finish()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        setStepIndex((value) => Math.min(STEPS.length - 1, value + 1))
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setStepIndex((value) => Math.max(0, value - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null
  const Icon = step.icon
  const last = stepIndex === STEPS.length - 1
  const W = viewport.w
  const H = viewport.h
  const hasHole = Boolean(rect && rect.width > 4 && rect.height > 4)

  let cardLeft = (W - 480) / 2
  let cardTop = H / 2 - 190
  if (hasHole && rect) {
    const width = CARD_W
    if (W - rect.right > width + 28) cardLeft = rect.right + 18
    else if (rect.left > width + 28) cardLeft = rect.left - width - 18
    else cardLeft = Math.min(W - width - 16, Math.max(16, rect.left + rect.width / 2 - width / 2))
    cardTop = Math.min(H - 300, Math.max(16, rect.top + rect.height / 2 - 120))
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="首次使用指引"
      style={{ position: 'fixed', inset: 0, zIndex: 9998, pointerEvents: 'none', fontFamily: '"Segoe UI", "Microsoft YaHei", sans-serif' }}
    >
      <style>{`
        @keyframes ccl-tour-pulse {
          0% { box-shadow: 0 0 0 0 rgba(255,105,0,0.55); }
          100% { box-shadow: 0 0 0 14px rgba(255,105,0,0); }
        }
        @keyframes ccl-tour-in { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
      `}</style>
      {hasHole && rect ? (
        <>
          <div style={{ position: 'absolute', left: 0, top: 0, width: W, height: Math.max(0, rect.top - 6), background: 'rgba(8,7,6,0.62)', pointerEvents: 'auto' }} />
          <div style={{ position: 'absolute', left: 0, top: rect.bottom + 6, width: W, height: Math.max(0, H - rect.bottom - 6), background: 'rgba(8,7,6,0.62)', pointerEvents: 'auto' }} />
          <div style={{ position: 'absolute', left: 0, top: rect.top - 6, width: Math.max(0, rect.left - 6), height: rect.height + 12, background: 'rgba(8,7,6,0.62)', pointerEvents: 'auto' }} />
          <div style={{ position: 'absolute', left: rect.right + 6, top: rect.top - 6, width: Math.max(0, W - rect.right - 6), height: rect.height + 12, background: 'rgba(8,7,6,0.62)', pointerEvents: 'auto' }} />
          <div style={{ position: 'absolute', left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12, border: '2px solid #ff6900', borderRadius: 12, pointerEvents: 'none', boxShadow: '0 0 0 1px rgba(255,105,0,0.35), 0 0 30px rgba(255,105,0,0.35)', animation: 'ccl-tour-pulse 1.6s ease-out infinite' }} />
        </>
      ) : (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(8,7,6,0.62)', backdropFilter: 'blur(5px)', pointerEvents: 'auto' }} />
      )}

      <div
        style={{
          position: 'absolute',
          left: cardLeft,
          top: cardTop,
          width: hasHole ? CARD_W : 480,
          maxHeight: H - 32,
          overflow: 'auto',
          borderRadius: 16,
          background: 'linear-gradient(160deg, #17140f, #0e0d0b 60%)',
          border: '1px solid rgba(255,255,255,0.12)',
          boxShadow: '0 30px 80px rgba(0,0,0,0.6)',
          color: '#fff',
          animation: 'ccl-tour-in 220ms cubic-bezier(0.16,1,0.3,1)',
          zIndex: 2,
          pointerEvents: 'auto'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
          <Logo size={24} />
          <span style={{ fontFamily: 'Consolas, monospace', fontSize: 11, letterSpacing: 1.6, color: '#8d8982' }}>{String(stepIndex + 1).padStart(2, '0')} / {String(STEPS.length).padStart(2, '0')}</span>
          <span style={{ marginLeft: 'auto' }} />
          <button type="button" aria-label="关闭指引" onClick={finish} style={{ border: 'none', background: 'transparent', color: '#a5a19a', cursor: 'pointer', display: 'flex', padding: 2 }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 12, padding: '16px 16px 12px' }}>
          <div style={{ flex: 'none', width: 40, height: 40, borderRadius: 10, background: 'rgba(255,105,0,0.12)', border: '1px solid rgba(255,105,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ff8b2e' }}>
            <Icon size={20} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: 'Consolas, monospace', fontSize: 11, letterSpacing: 2, color: '#ff6900' }}>{step.kicker}</div>
            <div style={{ marginTop: 6, fontSize: 21, fontWeight: 750, letterSpacing: -0.6, lineHeight: 1.25 }}>{step.title}</div>
            <p style={{ margin: '8px 0 0', fontSize: 13.5, lineHeight: 1.65, color: '#bdb8b0' }}>{step.body}</p>
            {step.points && (
              <div style={{ marginTop: 10, display: 'grid', gap: 5 }}>
                {step.points.map((point) => (
                  <div key={point} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12.5, color: '#e8e3db' }}>
                    <span style={{ width: 4, height: 4, borderRadius: 2, background: '#ff6900', marginTop: 7, flex: 'none' }} />
                    {point}
                  </div>
                ))}
              </div>
            )}
            {step.advanceOnClick && hasHole && (
              <div style={{ marginTop: 12, fontSize: 12, color: '#ffb27a' }}>点击高亮处继续，或按「下一步」跳过。</div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 14px', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          <button type="button" onClick={finish} style={{ border: 'none', background: 'transparent', color: '#8d8982', fontSize: 12.5, cursor: 'pointer', padding: '6px 4px' }}>
            跳过
          </button>
          <span style={{ marginLeft: 'auto' }} />
          <button
            type="button"
            disabled={stepIndex === 0}
            onClick={() => setStepIndex((value) => Math.max(0, value - 1))}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '7px 10px', borderRadius: 7, border: '1px solid rgba(255,255,255,0.14)', background: 'transparent', color: stepIndex === 0 ? '#5a554e' : '#e8e3db', fontSize: 12.5, cursor: stepIndex === 0 ? 'default' : 'pointer' }}
          >
            <ChevronLeft size={13} /> 上一步
          </button>
          <button
            type="button"
            onClick={() => (last ? finish() : setStepIndex((value) => Math.min(STEPS.length - 1, value + 1)))}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '7px 14px', borderRadius: 7, border: 'none', background: '#ff6900', color: '#fff', fontSize: 12.5, fontWeight: 650, cursor: 'pointer' }}
          >
            {last ? '开始使用' : '下一步'}
            {last ? <Check size={13} /> : <ChevronRight size={13} />}
          </button>
        </div>
      </div>
    </div>
  )
}