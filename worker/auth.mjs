import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export function ownerAuth(root) {
  const file = path.join(root, 'firebase.json')
  const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const ready = Boolean(config.apiKey && config.uid && config.email)
  const sessions = new Map()
  let attempts = []
  const lifetime = 3600
  const cookie = (token, seconds) =>
    'channel_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds

  return async function authorize(req, res, route, reply, body) {
    const token = req.headers.cookie?.match(/(?:^|;\s*)channel_session=([a-f0-9]{64})(?:;|$)/)?.[1]
    const now = Date.now()
    for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id)
    const authenticated = ready && sessions.has(token)
    if (route === '/api/session' && req.method === 'GET') {
      reply({ ready, authenticated })
      return false
    }
    if (route === '/api/logout' && req.method === 'POST') {
      sessions.delete(token)
      res.setHeader('Set-Cookie', cookie('', 0))
      reply({ authenticated: false })
      return false
    }
    if (ready && req.method === 'POST' && ['/api/login', '/api/reset'].includes(route)) {
      attempts = attempts.filter(time => time > now - 60000)
      if (attempts.length >= 5) {
        reply({ error: 'Please wait one minute before trying again.' }, 429)
        return false
      }
      attempts.push(now)
      const input = JSON.parse(await body(req, 4096))
      const reset = route === '/api/reset'
      const matches = typeof input?.email === 'string' &&
        input.email.trim().toLowerCase() === config.email.toLowerCase()
      if (!matches || (!reset && (typeof input.password !== 'string' || !input.password))) {
        if (reset) reply({ sent: true })
        else reply({ error: 'Check your email and password.' }, 401)
        return false
      }
      const method = reset ? 'sendOobCode' : 'signInWithPassword'
      const payload = reset ? { email: config.email, requestType: 'PASSWORD_RESET' } :
        { email: config.email, password: input.password, returnSecureToken: true }
      const result = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=' + encodeURIComponent(config.apiKey), {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      })
      const data = await result.json()
      if (reset) {
        if (result.ok) reply({ sent: true })
        else reply({ error: 'Firebase could not send the reset link. Try again later.' }, 503)
      } else if (result.ok && data.localId === config.uid && data.idToken) {
        const id = randomBytes(32).toString('hex')
        sessions.delete(token)
        sessions.set(id, now + lifetime * 1000)
        res.setHeader('Set-Cookie', cookie(id, lifetime))
        reply({ authenticated: true })
      } else reply({ error: 'Check your email and password.' }, 401)
      return false
    }
    if (!authenticated) reply({ error: 'Owner sign-in required.' }, 401)
    return authenticated
  }
}
