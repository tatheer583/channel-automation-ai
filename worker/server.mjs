import http from 'node:http'
import { ownerAuth } from './auth.mjs'
import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import {
  mkdirSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  createReadStream,
  statSync,
} from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { prepare, publish, requirements, validateImport } from './providers.mjs'

const targets = ['youtube', 'instagram', 'facebook']
const mime = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.srt': 'application/x-subrip',
}
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status })
}
async function body(req, limit) {
  if (Number(req.headers['content-length']) > limit) fail('File or request exceeds the size limit.', 413)
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > limit) fail('File or request exceeds the size limit.', 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function readObject(req, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    fail('Expected JSON.', 415)
  const bytes = await body(req, limit)
  let input
  try {
    input = JSON.parse(bytes)
  } catch {
    fail('Invalid JSON.')
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Expected a JSON object.')
  return input
}
function serveFile(req, res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) fail('File unavailable.', 404)
  const size = statSync(file).size
  const range = req.headers.range
  let start = 0,
    end = size - 1
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    if (!match) fail('Invalid range.', 416)
    start = Number(match[1])
    end = match[2] ? Math.min(end, Number(match[2])) : end
    if (start > end) fail('Invalid range.', 416)
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
  })
  createReadStream(file, { start, end })
    .on('error', () => res.destroy())
    .pipe(res)
}

export function createStudio({ root = '.studio', generate = prepare, upload = publish, authorize = ownerAuth(root) } = {}) {
  mkdirSync(root, { recursive: true })
  const credentialsFile = path.join(root, 'accounts.json')
  const knownKeys = new Set(Object.values(requirements).flat())
  const credentials = existsSync(credentialsFile) ? JSON.parse(readFileSync(credentialsFile, 'utf8')) : {}
  for (const [key, value] of Object.entries(credentials)) {
    if (knownKeys.has(key)) process.env[key] = value
  }
  let youtubeGrant
  function persistCredentials(input) {
    const updated = { ...credentials, ...input }
    writeFileSync(credentialsFile + '.tmp', JSON.stringify(updated), { mode: 0o600 })
    renameSync(credentialsFile + '.tmp', credentialsFile)
    Object.assign(credentials, input)
    Object.assign(process.env, input)
  }
  const jobs = new Map()
  const folder = (job) => path.join(root, job.id)
  function save(job) {
    const file = path.join(folder(job), 'job.json')
    writeFileSync(file + '.tmp', JSON.stringify(job), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  for (const id of readdirSync(root)) {
    const file = path.join(root, id, 'job.json')
    if (!existsSync(file)) continue
    const job = JSON.parse(readFileSync(file, 'utf8'))
    if (['producing', 'receiving'].includes(job.status)) {
      job.status = 'failed'
      job.error = 'Worker restarted. Resume to use completed assets.'
      save(job)
    }
    if (job.status === 'publishing') {
      job.status = 'check delivery'
      job.error = 'Worker restarted during delivery. Check the destination before retrying.'
      save(job)
    }
    jobs.set(id, job)
  }
  const ffmpeg = ['ffmpeg', 'ffprobe'].every(
    (tool) => spawnSync(tool, ['-version'], { windowsHide: true }).status === 0,
  )
  const signIns = {}
  const toolNames = { flow: 'gflow', notebooklm: 'notebooklm' }
  const googleTools = Object.fromEntries(
    Object.entries(toolNames).map(([key, tool]) => {
      const executable = process.platform === 'win32' ? tool + '.exe' : tool
      return [
        key,
        process.env.PATH.split(path.delimiter).some((dir) => existsSync(path.join(dir, executable))),
      ]
    }),
  )
  const connections = () =>
    Object.fromEntries(
      Object.entries(requirements).map(([k, keys]) => [k, keys.every((key) => process.env[key])]),
    )
  async function produce(job) {
    job.status = 'producing'
    job.error = ''
    save(job)
    try {
      const previous = job.dailyDate ? recentDaily(job.id).map(item => item.copy.script) : []
      await generate(job, folder(job), () => save(job), previous)
    } catch (err) {
      job.status = 'failed'
      job.error = err.message
    }
    save(job)
  }
  async function deliver(job) {
    job.status = 'publishing'
    job.error = ''
    save(job)
    for (const platform of job.targets) {
      if (job.receipts[platform]) continue
      job.stage = 'Uploading to ' + platform
      save(job)
      try {
        job.receipts[platform] = await upload(platform, path.join(folder(job), 'final.mp4'), job.copy, job.publishAt)
        delete job.errors[platform]
      } catch (err) {
        job.errors[platform] = err.message
      }
      save(job)
    }
    job.status = job.targets.every((p) => job.receipts[p]) ? 'submitted' : 'check delivery'
    job.stage = job.status === 'submitted' ? (job.publishAt ? 'Scheduled on YouTube' : 'All uploads acknowledged') : 'Check channels before retrying'
    save(job)
  }

  const planFile = path.join(root, 'daily.json')
  let daily = existsSync(planFile) ? JSON.parse(readFileSync(planFile, 'utf8')) :
    { enabled: false, niche: '', time: '18:00', mode: 'motion' }
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const dateKey = (date) => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-')
  function nextSlot() {
    const now = new Date()
    const slot = new Date(now)
    const [hour, minute] = daily.time.split(':').map(Number)
    const reserved = new Set([...jobs.values()].filter(j => j.publishAt).map(j => dateKey(new Date(j.publishAt))))
    for (;;) {
      slot.setHours(hour, minute, 0, 0)
      if (slot.getTime() > now.getTime() + 15*60000 && slot.getHours() === hour && !reserved.has(dateKey(slot))) return slot.toISOString()
      slot.setDate(slot.getDate()+1)
    }
  }
  function startJob(job) {
    mkdirSync(folder(job))
    jobs.set(job.id, job)
    void produce(job)
  }
  function recentDaily(excludeId) {
    return [...jobs.values()]
      .filter(item => item.dailyDate && item.id !== excludeId && item.copy?.script)
      .sort((a, b) => b.created.localeCompare(a.created))
      .slice(0, 14)
  }
  function dailyTick() {
    if (!daily.enabled || !ffmpeg || !connections().gemini || !connections().voice) return
    const day = dateKey(new Date())
    const previous = [...jobs.values()].filter(j => j.dailyDate)
    if (previous.some(j => j.dailyDate === day)) return
    startJob({ id: randomUUID(), created: new Date().toISOString(), dailyDate: day,
      domain: daily.niche, topic: 'Daily edition · ' + day, mode: daily.mode, captions: true,
      recentTitles: recentDaily().map(item => item.copy.title),
      targets: ['youtube'], receipts: {}, errors: {}, stage: 'Starting' })
  }

  const server = http.createServer(async (req, res) => {
    function reply(value, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self' https://accounts.google.com/gsi/client",
      "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
      "connect-src 'self' blob: data: https://accounts.google.com/gsi/ https://*.googleapis.com",
      "img-src 'self' blob: data: https://*.googleusercontent.com https://*.ytimg.com",
      "media-src 'self' blob: data:",
      "frame-src https://accounts.google.com/gsi/",
      "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
    ].join('; '))
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    try {
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || ''))
        fail('Local access required.', 403)
      const origin = 'http://' + req.headers.host
      const url = new URL(req.url, origin)
      if (url.origin !== origin || !req.url.startsWith('/') || req.url.startsWith('//'))
        fail('Invalid request target.', 400)
      if (
        req.method !== 'GET' &&
        (req.headers.origin !== url.origin || req.headers['x-studio-action'] !== '1')
      )
        fail('Open the local studio to continue.', 403)
      if (url.pathname.startsWith('/api/') || url.pathname === '/oauth/youtube') {
        res.setHeader('Cache-Control', 'no-store')
        if (!(await authorize(req, res, url.pathname, reply, readObject))) return
      }
      if (url.pathname === '/api/studio' && req.method === 'GET')
        return reply({
          daily: { ...daily, zone, nextSlot: nextSlot() },
          ffmpeg,
          googleTools,
          signIns,
          connections: connections(),
          jobs: [...jobs.values()].sort((a, b) => b.created.localeCompare(a.created)),
        })
      if (url.pathname === '/api/daily' && req.method === 'POST') {
        const input = await readObject(req, 4096)
        if (typeof input.enabled !== 'boolean' || typeof input.time !== 'string' || typeof input.niche !== 'string' ||
            input.niche.length > 500 || !['motion','google'].includes(input.mode) ||
            !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time)) fail('Check the daily plan fields.')
        if (input.enabled && (!input.niche.trim() || !ffmpeg || !connections().gemini || !connections().voice))
          fail('Enter a channel brief and configure Gemini, ElevenLabs and FFmpeg first.')
        const plan = { enabled: input.enabled, niche: input.niche.trim(), time: input.time, mode: input.mode }
        writeFileSync(planFile + '.tmp', JSON.stringify(plan))
        renameSync(planFile + '.tmp', planFile)
        daily = plan
        dailyTick()
        return reply({ saved: true })
      }
      const login = /^\/api\/(flow|notebooklm)\/login$/.exec(url.pathname)
      if (login && req.method === 'POST') {
        const key = login[1]
        if (!googleTools[key]) fail('Install the selected CLI first.')
        if (signIns[key] === 'Signing in') fail('Check your Chrome window.', 409)
        const args = key === 'flow' ? ['auth', 'login'] : ['login']
        const child = spawn(toolNames[key], [...args, '--browser', 'chrome'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 360000,
        })
        signIns[key] = 'Signing in'
        child.on('error', () => {
          signIns[key] = 'Login failed'
        })
        child.on('close', (code) => {
          signIns[key] = code === 0 ? 'Signed in' : 'Login failed'
        })
        return reply({ started: true }, 202)
      }
      if (url.pathname === '/api/youtube/connect' && req.method === 'POST') {
        if (!process.env.YT_CLIENT_ID || !process.env.YT_CLIENT_SECRET)
          fail('Save your Google desktop OAuth client ID and secret first.')
        const verifier = randomUUID() + randomUUID()
        const redirect = 'http://127.0.0.1:' + url.port + '/oauth/youtube'
        youtubeGrant = { state: randomUUID(), verifier, redirect, expires: Date.now() + 600000 }
        const params = new URLSearchParams({
          client_id: process.env.YT_CLIENT_ID,
          redirect_uri: redirect,
          response_type: 'code',
          scope: 'https://www.googleapis.com/auth/youtube.upload',
          access_type: 'offline',
          prompt: 'consent',
          state: youtubeGrant.state,
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        })
        return reply({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params })
      }
      if (url.pathname === '/oauth/youtube' && req.method === 'GET') {
        const grant = youtubeGrant
        if (!grant || grant.expires < Date.now() || url.searchParams.get('state') !== grant.state)
          fail('Session expired. Connect YouTube again.')
        youtubeGrant = undefined
        const code = url.searchParams.get('code')
        if (!code) fail('Google sign-in was cancelled.')
        const result = await fetch('https://oauth2.googleapis.com/token', {
          redirect: 'error',
          method: 'POST',
          signal: AbortSignal.timeout(30000),
          body: new URLSearchParams({
            code,
            code_verifier: grant.verifier,
            client_id: process.env.YT_CLIENT_ID,
            client_secret: process.env.YT_CLIENT_SECRET,
            grant_type: 'authorization_code',
            redirect_uri: grant.redirect,
          }),
        })
        const token = await result.json()
        if (!result.ok || !token.refresh_token)
          fail('Google did not issue an offline grant. Reconnect and grant upload access.')
        if ([...jobs.values()].some((job) => job.status === 'publishing'))
          fail('Wait for current uploads before changing YouTube accounts.')
        persistCredentials({ YT_REFRESH_TOKEN: token.refresh_token })
        res.writeHead(303, { Location: '/#/production', 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      if (url.pathname === '/api/connections' && req.method === 'POST') {
        const input = await readObject(req, 32768)
        for (const [key, value] of Object.entries(input)) {
          if (
            !knownKeys.has(key) ||
            typeof value !== 'string' ||
            !value.trim() ||
            value.length > 8192 ||
            /\p{Cc}/u.test(value)
          )
            fail('Invalid credential field.')
        }
        if ([...jobs.values()].some((job) => job.status === 'publishing' || job.status === 'producing'))
          fail('Wait for active jobs before changing accounts.', 409)
        persistCredentials(input)
        return reply({ saved: true })
      }
      if (url.pathname === '/api/jobs' && req.method === 'POST') {
        const input = await readObject(req, 16384)
        if (typeof input.topic !== 'string' || typeof (input.domain ?? '') !== 'string')
          fail('Enter a text topic and channel direction.')
        const topic = input.topic.trim()
        const domain = (input.domain ?? '').trim()
        if (
          !topic ||
          topic.length > 500 ||
          domain.length > 500 ||
          !['motion', 'google', 'flow', 'notebooklm', 'import'].includes(input.mode)
        )
          fail('Check the topic and video source.')
        if (
          !Array.isArray(input.targets) ||
          !input.targets.length ||
          input.targets.some((p) => !targets.includes(p))
        )
          fail('Choose your destinations.')
        if (input.mode in googleTools && !googleTools[input.mode])
          fail('Install and sign in to the selected Google tool first.', 409)
        const connected = connections()
        if (!ffmpeg || !connected.gemini || !connected.voice)
          fail('Configure Gemini, ElevenLabs and FFmpeg before generating.', 409)
        const job = {
          id: randomUUID(),
          created: new Date().toISOString(),
          topic,
          domain,
          captions: input.captions === true,
          mode: input.mode,
          targets: [...new Set(input.targets)],
          receipts: {},
          errors: {},
          stage: 'Starting',
        }
        startJob(job)
        return reply(job, 202)
      }
      const match =
        /^\/api\/jobs\/([\da-f-]+)\/(source|preview|subtitles|approve|resume|retry|discard)$/.exec(
          url.pathname,
        )
      if (match) {
        const job = jobs.get(match[1])
        if (!job) fail('Job unavailable.', 404)
        const action = match[2]
        if (
          ['preview', 'subtitles'].includes(action) &&
          req.method === 'GET' &&
          ['review', 'publishing', 'submitted', 'check delivery'].includes(job.status)
        )
          return serveFile(
            req,
            res,
            path.join(folder(job), action === 'subtitles' ? 'captions.srt' : 'final.mp4'),
          )
        if (req.method !== 'POST') fail('Action unavailable.', 405)
        if (action === 'discard' && ['review', 'failed', 'awaiting source'].includes(job.status)) {
          job.status = 'discarded'
          job.stage = 'Closed without publishing'
          save(job)
        } else if (action === 'source' && job.status === 'awaiting source') {
          if (req.headers['content-type']?.split(';')[0].toLowerCase() !== 'video/mp4')
            fail('Choose an MP4 export.', 415)
          const temporary = path.join(folder(job), 'source.tmp')
          job.status = 'receiving'
          save(job)
          try {
            const video = await body(req, 150 * 1024 * 1024)
            if (video.subarray(4, 8).toString() !== 'ftyp') fail('Choose an MP4 export.')
            writeFileSync(temporary, video)
            if (!(await validateImport(temporary))) fail('Choose an MP4 with a readable video track.')
            renameSync(temporary, path.join(folder(job), 'source.mp4'))
          } catch (e) {
            job.status = 'awaiting source'
            save(job)
            if (existsSync(temporary)) unlinkSync(temporary)
            throw e
          }
          void produce(job)
        } else if (action === 'resume' && job.status === 'failed') {
          void produce(job)
        } else if (action === 'approve' && job.status === 'review') {
          const input = await readObject(req, 32768)
          if (job.status !== 'review') fail('This review has already closed.', 409)
          const chosen = input.targets ?? job.targets
          if (!Array.isArray(chosen) || !chosen.length || chosen.some((p) => !job.targets.includes(p)))
            fail('Check your publishing destinations.')
          if (!chosen.every((p) => connections()[p]))
            fail('Configure each selected publishing account first.', 409)
          for (const key of ['title', ...chosen]) {
            const limit = { title: 100, youtube: 4500, instagram: 2200, facebook: 4500 }[key]
            if (typeof input[key] !== 'string' || !input[key].trim() || input[key].length > limit)
              fail('Check the ' + key + ' text and length.')
          }
          if (job.dailyDate) {
            const slot = nextSlot()
            if (input.publishAt !== slot) fail('The next available time changed. Review the new time and approve again.', 409)
            job.publishAt = slot
          }
          for (const key of ['title', ...chosen]) job.copy[key] = input[key].trim()
          job.targets = [...new Set(chosen)]
          job.approvedAt = new Date().toISOString()
          void deliver(job)
        } else if (action === 'retry' && job.approvedAt && job.status === 'check delivery') {
          if (job.publishAt && Date.parse(job.publishAt) < Date.now()+15*60000) {
            delete job.publishAt
            delete job.approvedAt
            job.status = 'review'
            job.stage = 'Approve a new release time'
            save(job)
          } else void deliver(job)
        } else fail('Action unavailable at this stage.', 409)
        return reply(job, 202)
      }
      if (url.pathname.startsWith('/api/') || req.method !== 'GET') fail('Unknown endpoint.', 404)
      const dist = path.resolve('dist')
      const file = path.resolve(
        dist,
        '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname),
      )
      if (!file.startsWith(dist + path.sep)) fail('Invalid path.', 403)
      serveFile(req, res, file)
    } catch (err) {
      if (err.status) reply({ error: err.message }, err.status)
      else reply({ error: 'Studio request failed. Check the input and try again.' }, 400)
    }
  })
  let timer
  server.on('listening', () => {
    dailyTick()
    timer = setInterval(dailyTick, 30000)
    timer.unref()
  })
  server.on('close', () => clearInterval(timer))
  return server
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4180)
  createStudio().listen(port, '127.0.0.1', () => console.log('Production studio at http://127.0.0.1:' + port))
}
