export function SplashScreen({ leaving, ready }: { leaving: boolean; ready: boolean }) {
  const letters = ['青', '川', '启', '动', '器']
  return (
    <div
      className={`splash ${leaving ? 'is-leaving' : ''} ${ready ? 'is-ready' : ''}`}
      role="status"
      aria-live="polite"
      aria-label={ready ? '准备就绪' : '正在启动青川启动器'}
    >
      <span className="splash-foot splash-foot--left">PAPER / INK</span>
      <span className="splash-foot splash-foot--right">MINECRAFT JAVA EDITION</span>

      <div className="splash-center">
        <div className="splash-mark" aria-hidden="true">
          <svg viewBox="0 0 120 120" width="112" height="112">
            <path className="splash-path splash-path--top" d="M60 16 100 39 60 62 20 39Z" />
            <path className="splash-path splash-path--left" d="M20 39 60 62v42L20 81Z" />
            <path className="splash-path splash-path--right" d="M100 39 60 62v42l40-23Z" />
            <path className="splash-path splash-path--inner" d="M60 16v46M20 39l40 23 40-23" />
          </svg>
        </div>

        <span className="splash-kicker">CYANCRAFT / WORKSPACE</span>
        <h1 className="splash-wordmark" aria-label="青川启动器">
          {letters.map((letter, index) => (
            <span key={letter} style={{ animationDelay: `${0.28 + index * 0.055}s` }}>
              {letter}
            </span>
          ))}
        </h1>
        <span className="splash-sub">A QUIET PLACE TO BEGIN</span>

        <div className="splash-progress" aria-hidden="true">
          <span className="splash-progress-fill" />
        </div>
        <span className="splash-status">
          {ready ? '准备就绪' : '正在读取本机配置与账户信息'}
        </span>
      </div>
    </div>
  )
}
