import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles/shell.css'
import './styles/components.css'
import './styles/pages.css'
import App from './App.tsx'
import OwnerAccess from './OwnerAccess.tsx'

import { SearchDemo } from './components/SearchReview'
import './styles/showcase.css'

if (['localhost', '127.0.0.1'].includes(location.hostname)) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode><OwnerAccess><App /></OwnerAccess></StrictMode>,
  )
} else {
  createRoot(document.getElementById('demo')!).render(<SearchDemo />)
}
