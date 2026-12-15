import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles/shell.css'
import './styles/components.css'
import './styles/pages.css'
import App from './App.tsx'
import OwnerAccess from './OwnerAccess.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OwnerAccess><App /></OwnerAccess>
  </StrictMode>,
)
