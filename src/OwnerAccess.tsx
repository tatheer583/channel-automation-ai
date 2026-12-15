import { useEffect, useState, type ReactNode } from 'react'
import { LockKeyhole } from 'lucide-react'
import './styles/access.css'

const local = ['127.0.0.1', 'localhost'].includes(location.hostname)
const studio = 'http://127.0.0.1:4180/'

async function submit(action: string, payload = {}) {
  const response = await fetch('/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-studio-action': '1' },
    body: JSON.stringify(payload),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

export async function signOut() {
  await submit('logout')
  location.reload()
}

export default function OwnerAccess({ children }: { children: ReactNode }) {
  const [state, setState] = useState(local ? 'checking' : 'launch')
  const [reset, setReset] = useState(false)
  const [project, setProject] = useState('')
  const [sent, setSent] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!local) return
    let active = true
    async function check() {
      try {
        const result = await (await fetch('/api/session', { cache: 'no-store' })).json()
        if (active) setProject(result.enrollment || '')
        if (active) setState(result.authenticated ? 'open' : result.ready ? 'login' : 'setup')
      } catch {
        if (active) setState('offline')
      }
    }
    void check()
    const timer = window.setInterval(check, 15000)
    return () => { active = false; clearInterval(timer) }
  }, [])

  const firstTime = Boolean(project) && !sent
  const requestLink = reset || firstTime
  if (state === 'open') return children
  return (
    <main className="owner-access">
      <section>
        <strong><LockKeyhole size={18} /> ChannelAI</strong>
        <h1>{firstTime ? 'Set up your studio' : reset ? 'Set your password' : 'Private studio'}</h1>
        {state === 'launch' && <>
          <p>Open the studio on your production computer to sign in and manage your videos.</p>
          <a href={studio}>Open secure sign-in →</a>
        </>}
        {state === 'checking' && <p>Checking your session…</p>}
        {state === 'offline' && <p>Start your production worker to sign in.</p>}
        {state === 'setup' && <><p>Connect a Firebase project on this computer to enable owner sign-in.</p>
          <a href="https://github.com/tatheer583/channel-automation-ai/blob/main/docs/SETUP.md#personal-sign-in">Open setup guide</a></>}
        {state === 'login' && <form onSubmit={async event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          setMessage('')
          setBusy(true)
          try {
            await submit(requestLink ? 'reset' : 'login', { ...Object.fromEntries(data), project })
            if (requestLink) {
              setSent(true)
              setReset(false)
              setMessage('Check your email and spam folder. Set your password using the Firebase link, then sign in here.')
            }
            else setState('open')
          } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Sign-in failed.')
          } finally {
            setBusy(false)
          }
        }}>
          <label>Owner email<input type="email" name="email" autoComplete="username" required /></label>
          {requestLink && project && <p>Use Firebase project <b>{project}</b> to create your owner account and send a password link to your email.</p>}
          {!requestLink && <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>}
          {message && <p role="status">{message}</p>}
          <button disabled={busy}>{busy ? 'Please wait…' : requestLink ? 'Email password link' : 'Sign in'}</button>
          <button type="button" disabled={busy} onClick={() => { setSent(true); setReset(!requestLink); setMessage('') }}>
            {requestLink ? 'I already have a password · Sign in' : 'Set or reset password'}
          </button>
        </form>}
      </section>
    </main>
  )
}
