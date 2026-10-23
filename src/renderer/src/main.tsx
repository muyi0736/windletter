import { createRoot } from 'react-dom/client'
import App from './App'
import './styles/base.css'
import './styles/components.css'
import './styles/pages.css'
import './styles/instances.css'
import './styles/paper.css'

const container = document.getElementById('root')
if (!container) throw new Error('缺少应用挂载点')

createRoot(container).render(<App />)
