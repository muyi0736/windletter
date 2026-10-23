import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/base.css'
import './styles/components.css'
import './styles/pages.css'
import './styles/instances.css'
import './styles/paper.css'

const container = document.getElementById('root')
if (!container) throw new Error('缺少应用挂载点')

// 在 React 读取配置前先套用上次的主题，避免启动动画首帧闪烁。
const cachedTheme = localStorage.getItem('ccl-theme') ?? 'light'
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
const dark = cachedTheme === 'dark' || (cachedTheme === 'system' && prefersDark)
document.documentElement.dataset.theme = dark ? 'dark' : 'light'
document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
document.documentElement.dataset.accent = localStorage.getItem('ccl-accent') || 'cyan'

createRoot(container).render(<App />)
