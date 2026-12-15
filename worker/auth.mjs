import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function ownerAuth(root) {
  const file = path.join(root, 'firebase.json')
  const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const ready = Boolean(config.apiKey && config.email && (config.uid || config.projectId))
  async function firebase(method, payload) {
    const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=' + encodeURIComponent(config.apiKey), {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    })
    return { ok: response.ok, data: await response.json() }
  }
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
      reply({ ready, authenticated, enrollment: ready && !config.uid ? config.projectId : undefined })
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
        if (!config.uid) reply({ error: 'Enter the email linked to the studio owner.' }, 400)
        else if (reset) reply({ sent: true })
        else reply({ error: 'Check your email and password.' }, 401)
        return false
      }
      if (!config.uid && reset) {
        if (input.project !== config.projectId) {
          reply({ error: 'Confirm the Firebase project first.' }, 400)
          return false
        }
        const created = await firebase('signUp', {
          email: config.email,
          password: randomBytes(32).toString('base64url') + 'aB2!',
          returnSecureToken: true,
        })
        if (!created.ok && created.data.error?.message !== 'EMAIL_EXISTS') {
          reply({ error: 'Firebase could not create the owner. Check email/password sign-in and try again.' }, 503)
          return false
        }
      }
      const method = reset ? 'sendOobCode' : 'signInWithPassword'
      const payload = reset ? { email: config.email, requestType: 'PASSWORD_RESET' } :
        { email: config.email, password: input.password, returnSecureToken: true }
      const { ok, data } = await firebase(method, payload)
      if (!reset && !config.uid && ok && data.localId && data.idToken) {
        const lookup = await firebase('lookup', { idToken: data.idToken })
        const user = lookup.data.users?.[0]
        if (!lookup.ok || user?.localId !== data.localId ||
            user.email?.toLowerCase() !== config.email.toLowerCase()) {
          reply({ error: 'Firebase could not confirm the studio owner.' }, 403)
          return false
        }
        if (!user.emailVerified) {
          const verification = await firebase('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: data.idToken })
          reply({ error: verification.ok ? 'Open the verification link sent to your email, then sign in again.' : 'Unable to send verification. Try again later.' }, 403)
          return false
        }
        if (!config.uid) {
          writeFileSync(file + '.tmp', JSON.stringify({ ...config, uid: user.localId }), { mode: 0o600 })
          renameSync(file + '.tmp', file)
          config.uid = user.localId
        }
      }
      if (reset) {
        if (ok) reply({ sent: true })
        else reply({ error: 'Firebase could not send the reset link. Try again later.' }, 503)
      } else if (ok && config.uid && data.localId === config.uid && data.idToken) {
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
