import { useState, useRef } from 'react'

const fields = [
  ['GEMINI_API_KEY', 'Gemini API key'],
  ['ELEVENLABS_API_KEY', 'ElevenLabs API key'],
  ['ELEVENLABS_VOICE_ID', 'ElevenLabs voice ID'],
  ['YT_CLIENT_ID', 'YouTube OAuth client ID'],
  ['YT_CLIENT_SECRET', 'YouTube OAuth client secret'],
  ['YT_REFRESH_TOKEN', 'YouTube refresh token'],
  ['META_PAGE_TOKEN', 'Meta Page access token'],
  ['FACEBOOK_PAGE_ID', 'Facebook Page ID'],
  ['INSTAGRAM_ACCOUNT_ID', 'Instagram professional account ID'],
]

export default function StudioSetup({ refresh }: { refresh: () => Promise<void> }) {
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const modal = useRef<HTMLDialogElement>(null)
  return (
    <>
      <button className="open-setup" onClick={() => modal.current?.showModal()}>
        Configure accounts
      </button>
      <dialog ref={modal} className="setup-modal">
        <header>
          <h3>Configure accounts</h3>
          <button onClick={() => modal.current?.close()} aria-label="Close account settings">
            ×
          </button>
        </header>
        <form
          className="cut-fields"
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault()
            const form = e.currentTarget
            const values = Object.fromEntries(
              [...new FormData(form)].filter(([, value]) => String(value).trim()),
            )
            if (!Object.keys(values).length) return
            setSaving(true)
            try {
              const response = await fetch('/api/connections', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-studio-action': '1' },
                body: JSON.stringify(values),
              })
              const result = await response.json()
              if (!response.ok) throw new Error(result.error)
              form.reset()
              setMessage('Saved on this computer.')
              await refresh()
            } catch (err) {
              setMessage(err instanceof Error ? err.message : 'Could not save credentials.')
            } finally {
              setSaving(false)
            }
          }}
        >
          <p>Keys are stored in a local file on this computer. Fill only the fields you want to update.</p>
          {fields.map(([name, label]) => (
            <label key={name}>
              {name === 'GEMINI_API_KEY' && <strong>Generation</strong>}
              {name === 'YT_CLIENT_ID' && <strong>YouTube · Desktop OAuth</strong>}
              {name === 'META_PAGE_TOKEN' && <strong>Meta · Page and professional account</strong>}
              {label}
              <input name={name} type="password" autoComplete="new-password" spellCheck={false} />
            </label>
          ))}
          <button type="submit" disabled={saving}>
            Save account settings
          </button>
          <span role="status">{message}</span>
        </form>
        <button
          type="button"
          onClick={async () => {
            try {
              const response = await fetch('/api/youtube/connect', {
                method: 'POST',
                headers: { 'x-studio-action': '1' },
              })
              const result = await response.json()
              if (!response.ok) throw new Error(result.error)
              window.location.assign(result.url)
            } catch (err) {
              setMessage(err instanceof Error ? err.message : 'Google sign-in unavailable.')
            }
          }}
        >
          Connect YouTube with Google
        </button>
      </dialog>
    </>
  )
}
