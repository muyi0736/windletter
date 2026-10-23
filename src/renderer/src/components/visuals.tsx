import { useId } from 'react'
import type { InstalledVersion } from '@shared/types'
import { hashString, loaderKind } from '../lib/format'

interface Palette {
  top: string
  left: string
  right: string
  tint: string
  mark: string
}

const PALETTES: Record<string, Palette> = {
  release: { top: '#8fe6ef', left: '#3cbccd', right: '#1f8ea1', tint: 'rgba(60, 188, 205, 0.14)', mark: '#1c8797' },
  snapshot: { top: '#f8dc9d', left: '#e3a946', right: '#b47c23', tint: 'rgba(227, 169, 70, 0.15)', mark: '#a8721c' },
  old: { top: '#cfc6ee', left: '#9486c8', right: '#6a5da1', tint: 'rgba(148, 134, 200, 0.15)', mark: '#62559a' },
  fabric: { top: '#a9dced', left: '#57a9c9', right: '#377f9c', tint: 'rgba(87, 169, 201, 0.15)', mark: '#347c98' },
  forge: { top: '#f2c69f', left: '#d1844d', right: '#a55b2b', tint: 'rgba(209, 132, 77, 0.15)', mark: '#965022' },
  neoforge: { top: '#f4b998', left: '#dc7541', right: '#ac4f20', tint: 'rgba(220, 117, 65, 0.15)', mark: '#9a4418' },
  quilt: { top: '#dcc6f0', left: '#aa7bd3', right: '#7f54a6', tint: 'rgba(170, 123, 211, 0.15)', mark: '#744a9a' },
  optifine: { top: '#bfe6c8', left: '#6db884', right: '#4a8e5e', tint: 'rgba(109, 184, 132, 0.15)', mark: '#438157' },
  liteloader: { top: '#cdd6e1', left: '#93a1b3', right: '#6c7c90', tint: 'rgba(147, 161, 179, 0.16)', mark: '#637386' }
}

function paletteFor(kind: string | null | undefined, loader: string | null | undefined): Palette {
  const key = loaderKind(loader)
  if (key && PALETTES[key]) return PALETTES[key]
  return PALETTES[kind ?? 'release'] ?? PALETTES.release
}

const LOADER_MARKS: Record<string, string> = {
  fabric: 'F',
  forge: 'Fg',
  neoforge: 'N',
  quilt: 'Q',
  optifine: 'O',
  liteloader: 'L'
}

export function BlockIcon({
  version,
  type,
  loader,
  size = 48,
  className = ''
}: {
  version?: Pick<InstalledVersion, 'type' | 'loader'> | null
  type?: string | null
  loader?: string | null
  size?: number
  className?: string
}) {
  const kind =
    type ??
    (version?.type === 'snapshot' ? 'snapshot' : version?.type === 'old_beta' || version?.type === 'old_alpha' ? 'old' : 'release')
  const resolvedLoader = loader ?? version?.loader ?? null
  const palette = paletteFor(kind, resolvedLoader)
  const mark = LOADER_MARKS[loaderKind(resolvedLoader)]
  const uid = useId().replace(/:/g, '')
  const cubeGradient = `cube-${uid}`
  const topGradient = `cube-top-${uid}`

  return (
    <div
      className={`block-icon ${className}`}
      style={{ width: size, height: size, background: palette.tint }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 64 64" width={size * 0.76} height={size * 0.76}>
        <defs>
          <linearGradient id={cubeGradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={palette.left} />
            <stop offset="100%" stopColor={palette.right} />
          </linearGradient>
          <linearGradient id={topGradient} x1="0" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor={palette.top} />
            <stop offset="100%" stopColor={palette.left} />
          </linearGradient>
        </defs>
        <path d="M32 6 57 20 32 34 7 20Z" fill={`url(#${topGradient})`} />
        <path d="M7 20 32 34v23L7 43Z" fill={palette.left} />
        <path d="M57 20 32 34v23l25-14Z" fill={palette.right} />
        <path d="M32 27.3 48.3 18 32 8.7 15.7 18Z" fill="rgba(255,255,255,0.17)" />
        <path d="M32 25.5 48.3 16.2 32 6.9 15.7 16.2Z" fill="rgba(255,255,255,0.12)" />
        <path d="M12.5 26.5 18 29.6v5.2L12.5 31.7Z" fill="rgba(255,255,255,0.13)" />
        <path d="M32 34 57 20v6L32 40Z" fill="rgba(0,0,0,0.06)" />
      </svg>
      {mark && size >= 38 && (
        <span className="block-icon-mark" style={{ color: palette.mark }}>
          {mark}
        </span>
      )}
    </div>
  )
}

export function Avatar({
  name,
  seed,
  size = 38,
  className = ''
}: {
  name: string
  seed?: string | null
  size?: number
  className?: string
}) {
  const hash = hashString(seed || name || 'cyan')
  const hue = hash % 360
  const bg = `hsl(${hue} 46% 47%)`
  const light = `hsl(${hue} 54% 66%)`
  const lighter = `hsl(${hue} 60% 80%)`
  const dark = `hsl(${hue} 42% 24%)`

  let state = hash || 1
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }

  const pixels: { x: number; y: number; fill: string }[] = []
  for (let y = 1; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      if (random() > 0.52) {
        pixels.push({ x, y, fill: lighter })
        if (x < 3) pixels.push({ x: 7 - x, y, fill: lighter })
      }
    }
  }
  pixels.push({ x: 2, y: 4, fill: dark }, { x: 5, y: 4, fill: dark })
  pixels.push({ x: 1, y: 3, fill: light }, { x: 6, y: 3, fill: light })
  pixels.push({ x: 3, y: 5, fill: dark }, { x: 4, y: 5, fill: dark })
  pixels.push({ x: 3, y: 6, fill: light }, { x: 4, y: 6, fill: light })

  return (
    <div className={`avatar ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 8 8" width={size} height={size} shapeRendering="crispEdges">
        <rect width="8" height="8" fill={bg} />
        <rect x="0" y="0" width="8" height="1" fill={light} opacity="0.7" />
        <rect x="0" y="7" width="8" height="1" fill={dark} opacity="0.45" />
        {pixels.map((pixel, index) => (
          <rect key={index} x={pixel.x} y={pixel.y} width="1" height="1" fill={pixel.fill} />
        ))}
      </svg>
    </div>
  )
}

export function Logo({ size = 32 }: { size?: number }) {
  const uid = useId().replace(/:/g, '')
  return (
    <svg className="brand-logo" width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient id={`logo-bg-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#2ec7d4" />
          <stop offset="100%" stopColor="#0a8ca2" />
        </linearGradient>
        <linearGradient id={`logo-face-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#b8f4f8" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="12" fill={`url(#logo-bg-${uid})`} />
      <path d="M20 6.5 31.5 13v13L20 32.5 8.5 26V13Z" fill="rgba(255,255,255,0.12)" />
      <path d="M20 7 31 13.2 20 19.4 9 13.2Z" fill={`url(#logo-face-${uid})`} opacity="0.96" />
      <path d="M20 19.4 31 13.2v12.4L20 32Z" fill="#a9edf2" opacity="0.88" />
      <path d="M20 19.4 9 13.2v12.4L20 32Z" fill="#63d7e1" opacity="0.96" />
      <path d="M20 12.3 26 15.5 20 18.8 14 15.5Z" fill="rgba(255,255,255,0.34)" />
    </svg>
  )
}

export function HeroArt() {
  const uid = useId().replace(/:/g, '')
  return (
    <div className="hero-art" aria-hidden="true">
      <svg viewBox="0 0 480 380" width="100%" height="100%">
        <defs>
          <linearGradient id={`hero-top-${uid}`} x1="0" y1="0" x2="0.7" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.82" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.5" />
          </linearGradient>
          <linearGradient id={`hero-left-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.9" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.58" />
          </linearGradient>
          <linearGradient id={`hero-right-${uid}`} x1="0" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.55" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.24" />
          </linearGradient>
          <radialGradient id={`hero-glow-${uid}`}>
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.36" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
          <filter id={`hero-blur-${uid}`} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
        </defs>

        <circle cx="300" cy="205" r="160" fill={`url(#hero-glow-${uid})`} />
        <circle cx="350" cy="150" r="110" fill={`url(#hero-glow-${uid})`} opacity="0.5" />

        <g className="hero-orbit" opacity="0.55">
          <ellipse cx="278" cy="204" rx="192" ry="77" transform="rotate(-16 278 204)" />
          <circle cx="102" cy="148" r="4" fill="var(--accent)" opacity="0.65" />
          <circle cx="435" cy="264" r="3" fill="var(--accent)" opacity="0.5" />
        </g>

        <g className="hero-cloud" opacity="0.5">
          <rect x="70" y="83" width="58" height="16" rx="8" />
          <rect x="91" y="70" width="42" height="16" rx="8" />
          <rect x="352" y="55" width="72" height="15" rx="7.5" opacity="0.7" />
          <rect x="376" y="44" width="40" height="14" rx="7" opacity="0.7" />
        </g>

        <g className="hero-island hero-island--main">
          <path
            d="M318 124 424 183v6l-106 59-106-59v-6Z"
            fill={`url(#hero-top-${uid})`}
          />
          <path d="M212 183 318 242v82l-106-59Z" fill={`url(#hero-left-${uid})`} />
          <path d="M424 183 318 242v82l106-59Z" fill={`url(#hero-right-${uid})`} />
          <path d="M318 144 392 185 318 226 244 185Z" fill="rgba(255,255,255,0.1)" />
          <g className="hero-trees">
            <path d="M282 155 296 148l14 8-14 8Z" fill="rgba(255,255,255,0.34)" />
            <path d="M296 163v19l-14-8v-19Z" fill="rgba(23,42,54,0.24)" />
            <path d="M296 163v19l14-8v-19Z" fill="rgba(23,42,54,0.14)" />
            <path d="M340 137 351 132l11 6-11 6Z" fill="rgba(255,255,255,0.26)" />
            <path d="M351 143v15l-11-6v-15Z" fill="rgba(23,42,54,0.2)" />
            <path d="M351 143v15l11-6v-15Z" fill="rgba(23,42,54,0.12)" />
          </g>
          <g opacity="0.4" stroke="rgba(255,255,255,0.6)" strokeWidth="1">
            <path d="M244 209l30 17M392 209l-30 17" />
          </g>
        </g>

        <g className="hero-island hero-island--small">
          <path d="M128 256 178 284v3l-50 28-50-28v-3Z" fill={`url(#hero-top-${uid})`} opacity="0.85" />
          <path d="M78 284 128 312v38l-50-28Z" fill={`url(#hero-left-${uid})`} opacity="0.7" />
          <path d="M178 284 128 312v38l50-28Z" fill={`url(#hero-right-${uid})`} opacity="0.55" />
          <path d="M128 270 155 285 128 300 101 285Z" fill="rgba(255,255,255,0.12)" />
        </g>

        <g className="hero-island hero-island--tiny">
          <path d="M392 281 423 298v2l-31 17-31-17v-2Z" fill={`url(#hero-top-${uid})`} opacity="0.7" />
          <path d="M361 298 392 315v23l-31-17Z" fill={`url(#hero-left-${uid})`} opacity="0.58" />
          <path d="M423 298 392 315v23l31-17Z" fill={`url(#hero-right-${uid})`} opacity="0.44" />
        </g>

        <g className="hero-sparks" fill="var(--accent)">
          <path d="M158 104l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" opacity="0.7" />
          <path d="M403 128l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" opacity="0.5" />
          <circle cx="92" cy="201" r="2.6" opacity="0.5" />
          <circle cx="451" cy="205" r="2" opacity="0.4" />
          <circle cx="190" cy="75" r="2.2" opacity="0.35" />
          <circle cx="279" cy="330" r="2.4" opacity="0.45" />
          <circle cx="431" cy="349" r="1.8" opacity="0.35" />
        </g>
      </svg>
    </div>
  )
}

export function TextureDots() {
  return (
    <div className="texture-dots" aria-hidden="true">
      {Array.from({ length: 24 }, (_, index) => (
        <span key={index} style={{ animationDelay: `${(index % 7) * 0.4}s` }} />
      ))}
    </div>
  )
}
