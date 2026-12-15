import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  AudioLines,
  Check,
  CirclePlay,
  Clapperboard,
  Film,
  Layers3,
  Send,
  SlidersHorizontal,
} from 'lucide-react'
import StudioSetup from '../components/StudioSetup'
import { SearchReview } from '../components/SearchReview'
import '../styles/production.css'

const platforms = ['youtube', 'instagram', 'facebook'] as const
type Platform = (typeof platforms)[number]
const names = {
  gemini: 'Google Gemini',
  voice: 'ElevenLabs',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
}
type Copy = Record<Platform | 'title' | 'visual' | 'script', string> & { focusPhrase?: string }
interface Job {
  id: string
  dailyDate?: string
  publishAt?: string
  topic: string
  status: string
  stage: string
  captions: boolean
  copy?: Copy
  targets: Platform[]
  error?: string
  receipts: Partial<Record<Platform, string>>
  errors: Partial<Record<Platform, string>>
}
interface DailyPlan {
  enabled: boolean
  time: string
  niche: string
  mode: string
  zone: string
  nextSlot: string
}
interface Studio {
  daily: DailyPlan
  signIns: Record<string, string>
  googleTools: Record<string, boolean>
  jobs: Job[]
  connections: Record<string, boolean>
  ffmpeg: boolean
}
type Run = (fn: () => Promise<unknown>) => Promise<void>

async function action(route: string, payload: unknown = {}) {
  const response = await fetch('/api/' + route, {
    method: 'POST',
    headers: {
      'x-studio-action': '1',
      'Content-Type': payload instanceof File ? 'video/mp4' : 'application/json',
    },
    body: payload instanceof File ? payload : JSON.stringify(payload),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

function Destinations({
  options,
  selected,
  onChange,
}: {
  options: readonly Platform[]
  selected: Platform[]
  onChange: (value: Platform[]) => void
}) {
  return (
    <fieldset>
      <legend>Destinations</legend>
      <div className="cut-choices">
        {options.map((p) => (
          <label key={p}>
            <input
              type="checkbox"
              checked={selected.includes(p)}
              onChange={() =>
                onChange(selected.includes(p) ? selected.filter((item) => item !== p) : [...selected, p])
              }
            />
            {names[p]}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function DailySchedule({ plan, run, busy }: { plan: DailyPlan; run: Run; busy: boolean }) {
  const [niche, setNiche] = useState(plan.niche)
  const [time, setTime] = useState(plan.time)
  const [mode, setMode] = useState(plan.mode)
  const save = (enabled: boolean) => run(() => action('daily', { enabled, time, niche, mode }))
  return (
    <form className="cut-card cut-fields" onSubmit={e => { e.preventDefault(); void save(true) }}>
      <h3><Layers3 size={20} /> Daily YouTube schedule · {plan.enabled ? 'Active' : 'Paused'}</h3>
      <p>Get one narrated Short to review each day. After you approve the final cut, YouTube handles the timed release.</p>
      <label>Channel brief<input required maxLength={500} value={niche} placeholder="Travel tips for first-time visitors to Hunza, narrated in Urdu" onChange={e => setNiche(e.target.value)} /></label>
      <div className="daily-options">
        <label>Release time · {plan.zone}<input required type="time" value={time} onChange={e => setTime(e.target.value)} /></label>
        <label>Visuals<select value={mode} onChange={e => setMode(e.target.value)}>
          <option value="motion">Voice waveform &amp; highlighted words · local render</option>
          <option value="google">Voice-timed scenes · Gemini video API required</option>
        </select></label>
      </div>
      <div className="cut-actions"><button className="cut-submit" disabled={busy}>{plan.enabled ? 'Save schedule' : 'Start daily drafts'}</button>
      {plan.enabled && <button type="button" disabled={busy} onClick={() => run(() => action('daily', { ...plan, enabled: false }))}>Pause new drafts</button>}</div>
    </form>
  )
}

function Review({ job, run, busy, slot }: { job: Job; run: Run; busy: boolean; slot: string }) {
  const [draft, setDraft] = useState(job.copy!)
  const [selected, setSelected] = useState(job.targets)
  return (
    <div className="cut-review">
      <video controls preload="metadata" src={'/api/jobs/' + job.id + '/preview'} />
      <div className="cut-fields">
        <h3>Review the final cut</h3>
        <p>{draft.script}</p>
        <Destinations options={job.targets} selected={selected} onChange={setSelected} />
        {(['title', ...selected] as const).map((key) => (
          <label key={key}>
            {key === 'title' ? 'Video title' : names[key] + ' caption'}
            <textarea
              value={draft[key]}
              maxLength={key === 'title' ? 100 : key === 'instagram' ? 2200 : 4500}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
            />
          </label>
        ))}
        {selected.includes('youtube') && <SearchReview title={draft.title} description={draft.youtube}
          initial={typeof draft.focusPhrase === 'string' ? draft.focusPhrase : ''} />}
        <p>
          {job.dailyDate ? 'Approve a private YouTube upload for public release on ' + new Date(slot).toLocaleString() + '.' : selected.length
            ? 'Approval submits this cut publicly to ' + selected.map((p) => names[p]).join(', ') + '.'
            : 'Select a destination to publish.'}
        </p>
        <button
          className="cut-submit"
          disabled={busy || !selected.length}
          onClick={() => run(() => action('jobs/' + job.id + '/approve', { ...draft, targets: selected, publishAt: slot }))}
        >
          <Send size={15} /> {job.dailyDate ? 'Approve & schedule' : 'Approve & publish'}
        </button>
      </div>
    </div>
  )
}

function QueueItem({ job, run, busy, slot }: { job: Job; run: Run; busy: boolean; slot: string }) {
  const base = 'jobs/' + job.id + '/'
  return (
    <article className="cut-job">
      <header>
        <div>
          <small>{job.targets.map((p) => names[p]).join(' / ')}</small>
          <h4>{job.topic}</h4>
        </div>
        <span>{job.status}</span>
      </header>
      <p>{job.stage}{job.publishAt && ' · ' + new Date(job.publishAt).toLocaleString()}</p>
      {job.error && <p role="alert">{job.error}</p>}
      {job.status === 'awaiting source' && (
        <label className="cut-fields">
          Attach the MP4 export for this brief (up to 150 MB).
          <p>{job.copy?.visual}</p>
          <input
            aria-label="Attach MP4"
            type="file"
            accept="video/mp4"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void run(() => action(base + 'source', file))
              e.target.value = ''
            }}
          />
        </label>
      )}
      {job.status === 'failed' && (
        <button disabled={busy} onClick={() => run(() => action(base + 'resume'))}>
          Resume production
        </button>
      )}
      {job.status === 'review' && job.copy && <Review slot={slot} job={job} run={run} busy={busy} />}
      <div className="cut-actions">
        {['review', 'submitted', 'publishing', 'check delivery'].includes(job.status) && (
          <>
            <a download={job.id + '.mp4'} href={'/api/' + base + 'preview'}>
              Download MP4
            </a>
            {job.captions && (
              <a download={job.id + '.srt'} href={'/api/' + base + 'subtitles'}>
                Download subtitles
              </a>
            )}
          </>
        )}
        {['review', 'failed', 'awaiting source'].includes(job.status) && (
          <button disabled={busy} onClick={() => run(() => action(base + 'discard'))}>
            Close without publishing
          </button>
        )}
      </div>
      {Object.entries(job.receipts).map(([key, id]) => (
        <p key={key}>
          <Check size={14} /> {key} receipt · {id}
        </p>
      ))}
      {Object.entries(job.errors).map(([key, error]) => (
        <p key={key}>
          {key} · {error}
        </p>
      ))}
      {job.status === 'check delivery' && (
        <button disabled={busy} onClick={() => run(() => action(base + 'retry'))}>
          I checked the channels · retry unconfirmed uploads
        </button>
      )}
    </article>
  )
}

export default function Production() {
  const [studio, setStudio] = useState<Studio>()
  const [offline, setOffline] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [topic, setTopic] = useState(() => sessionStorage.getItem('draft-topic') || '')
  const [domain, setDomain] = useState(() => localStorage.getItem('studio-domain') || '')
  const [mode, setMode] = useState(() => localStorage.getItem('studio-source') || 'google')
  const [captions, setCaptions] = useState(() => localStorage.getItem('studio-captions') !== 'false')
  const [targets, setTargets] = useState<Platform[]>(() =>
    platforms.filter((p) =>
      (localStorage.getItem('studio-targets') ?? platforms.join(',')).split(',').includes(p),
    ),
  )
  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/studio', { cache: 'no-store' })
      if (!r.ok) throw new Error()
      const data = await r.json()
      if (!Array.isArray(data.jobs)) throw new Error()
      setStudio(data)
      setOffline(false)
    } catch {
      setOffline(true)
    }
  }, [])
  useEffect(() => {
    let active = true
    let timer: number
    async function poll() {
      await refresh()
      if (active) timer = window.setTimeout(poll, 3000)
    }
    void poll()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [refresh])
  async function run(fn: () => Promise<unknown>) {
    setMessage('')
    setBusy(true)
    try {
      await fn()
      await refresh()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setBusy(false)
    }
  }
  const jobs = studio?.jobs.filter((job) => job.status !== 'discarded') || []
  const stats = [
    { Icon: Layers3, label: 'Productions', value: jobs.length },
    {
      Icon: CirclePlay,
      label: 'Awaiting review',
      value: jobs.filter((job) => job.status === 'review').length,
    },
    { Icon: Send, label: 'Submitted', value: jobs.filter((job) => job.status === 'submitted').length },
  ]
  const missing =
    !studio || offline
      ? 'Start the local studio with npm start.'
      : !studio.ffmpeg
        ? 'Install FFmpeg and FFprobe to enable editing.'
        : !studio.connections.gemini || !studio.connections.voice
          ? 'Set up Gemini and ElevenLabs in Connections to generate a draft.'
          : studio.googleTools[mode] === false
            ? 'Install the selected Google client to use this source.'
            : ''
  return (
    <div className="production">
      <header className="cut-hero">
        <div>
          <h2>
            Production desk
          </h2>
          <p>Generate a daily Short, review the final cut and choose when it goes live.</p>
        </div>
        <span className="worker-status" data-online={!!studio && !offline}>
          {offline ? 'Worker offline' : studio ? 'Worker online' : 'Connecting…'}
        </span>
      </header>
      <div className="cut-stats">
        {stats.map(({ Icon, label, value }) => (
          <div key={label}>
            <Icon size={18} />
            <span>{label}</span>
            <b>{value}</b>
          </div>
        ))}
      </div>
      {message && (
        <p role="alert" className="cut-alert">
          {message}
        </p>
      )}
      {studio && !offline && <DailySchedule plan={studio.daily} run={run} busy={busy} />}
      {offline && <section className="cut-card cut-fields"><h3>Open your production worker</h3>
        <p>The daily queue runs on your computer. Open the local studio to connect accounts and review videos.</p>
        <div className="cut-actions"><a href="http://127.0.0.1:4180/#/production">Open local studio</a>
        <a href="https://github.com/tatheer583/channel-automation-ai/blob/main/docs/SETUP.md">First-time setup</a></div></section>}
      <div className="cut-columns">
        <form
          className="cut-card cut-fields"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              await action('jobs', { topic, domain, mode, targets, captions })
              setTopic('')
              sessionStorage.removeItem('draft-topic')
            })
          }}
        >
          <h3>
            <Film size={20} /> New production
          </h3>
          <label>
            Video topic
            <textarea
              required
              maxLength={500}
              rows={3}
              placeholder="What should your next short explain?"
              value={topic}
              onChange={(e) => {
                setTopic(e.target.value)
                sessionStorage.setItem('draft-topic', e.target.value)
              }}
            />
          </label>
          <label>
            Channel niche &amp; direction
            <input
              placeholder="e.g. Travel in Pakistan, narrated in Urdu"
              maxLength={500}
              value={domain}
              onChange={(e) => {
                setDomain(e.target.value)
                localStorage.setItem('studio-domain', e.target.value)
              }}
            />
          </label>
          <label>
            Video source
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value)
                localStorage.setItem('studio-source', e.target.value)
              }}
            >
              <option value="google">Google Gemini · automatic generation</option>
              <option value="flow">Google Flow · signed-in CLI</option>
              <option value="notebooklm">NotebookLM · signed-in CLI</option>
              <option value="import">Import an MP4 export</option>
            </select>
          </label>
          <label className="cut-caption">
            <input
              type="checkbox"
              checked={captions}
              onChange={(e) => {
                setCaptions(e.target.checked)
                localStorage.setItem('studio-captions', String(e.target.checked))
              }}
            />{' '}
            Highlight words as they’re spoken and time Gemini footage to the voice
          </label>
          <Destinations
            options={platforms}
            selected={targets}
            onChange={(next) => {
              setTargets(next)
              localStorage.setItem('studio-targets', next.join(','))
            }}
          />
          {missing && <p className="cut-note">{missing}</p>}
          <button className="cut-submit" disabled={busy || !topic.trim() || !targets.length || !!missing}>
            <Clapperboard size={17} /> Generate draft
          </button>
        </form>
        <aside className="cut-card">
          <h3>
            <SlidersHorizontal size={19} /> Connections
          </h3>
          {studio && !offline && <StudioSetup refresh={refresh} />}
          {Object.entries(names).map(([key, name]) => (
            <div className="cut-connection" key={key}>
              <span>{name}</span>
              <small data-ready={studio?.connections[key]}>
                {offline ? 'Offline' : studio?.connections[key] ? 'Configured' : 'Setup needed'}
              </small>
            </div>
          ))}
          {Object.entries(studio?.googleTools || {}).map(([key, installed]) => (
            <div className="cut-connection" key={key}>
              <span>{key === 'flow' ? 'Google Flow' : 'NotebookLM'}</span>
              {installed ? (
                <button
                  className="tool-login"
                  type="button"
                  disabled={offline || studio?.signIns?.[key] === 'Signing in'}
                  onClick={() => run(() => action(key + '/login'))}
                >
                  {studio?.signIns?.[key] || 'Sign in'}
                </button>
              ) : (
                <small>Optional install</small>
              )}
            </div>
          ))}
          <div className="cut-connection">
            <span>FFmpeg editor</span>
            <small data-ready={studio?.ffmpeg}>{studio?.ffmpeg ? 'Available' : 'Setup needed'}</small>
          </div>

          <details>
            <summary>Setup guide</summary>
            <p>
              Save your Gemini key, ElevenLabs key and voice ID under Configure accounts. For Flow or
              NotebookLM, sign in through the corresponding Chrome window. The community clients save your
              session locally.
            </p>
            <p>For publishing, connect YouTube with Google or add your Meta Page token and account IDs.</p>
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              Gemini keys ↗
            </a>{' '}
            ·{' '}
            <a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">
              ElevenLabs keys ↗
            </a>
          </details>
        </aside>
      </div>
      <section className="cut-card">
        <h3>
          <Activity size={20} /> Production queue
        </h3>
        {!jobs.length && (
          <div className="cut-empty">
            <AudioLines />
            <strong>Your queue is empty</strong>
            <p>Generated drafts and final cuts appear here.</p>
          </div>
        )}
        {jobs.map((job) => (
          <QueueItem slot={studio!.daily.nextSlot} job={job} run={run} busy={busy || offline} key={job.id} />
        ))}
      </section>
    </div>
  )
}
