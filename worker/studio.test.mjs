import { generateWithGoogleTool } from './google-tools.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { prepare, publish, render, requirements } from './providers.mjs'
import { createStudio } from './server.mjs'
import { containsPhrase, repeatedScript } from '../src/lib/editorial.mjs'

const exec = promisify(execFile)

const ENV_KEYS = [
  'GEMINI_API_KEY',
  'GEMINI_TEXT_MODEL',
  'GEMINI_VIDEO_MODEL',
  'ELEVENLABS_API_KEY',
  'ELEVENLABS_VOICE_ID',
  'ELEVENLABS_MODEL',
  'YT_CLIENT_ID',
  'YT_CLIENT_SECRET',
  'YT_REFRESH_TOKEN',
  'META_PAGE_TOKEN',
  'FACEBOOK_PAGE_ID',
  'INSTAGRAM_ACCOUNT_ID',
  'META_VERSION',
]

const SAMPLE_DRAFT = {
  title: 'How solar panels turn sunlight into power',
  script:
    'Sunlight knocks electrons free inside silicon cells, creating direct current that an inverter turns into clean home electricity every day without moving parts or fuel.',
  visual:
    'Vertical macro shot of crystalline solar cells catching morning light, cutting to a rooftop array and a smart meter climbing smoothly.',
  youtube:
    'Learn how photovoltaic cells convert sunlight into usable electricity in 15 seconds. #solar #cleanenergy #science',
  instagram: 'From photons to household power in 15 seconds. #solar #cleanenergy #shorts',
  facebook:
    'A quick visual breakdown of how rooftop solar panels generate clean electricity. #solar #energy #tech',
}

function clearProviderEnv() {
  for (const key of ENV_KEYS) delete process.env[key]
}

function setGenerationEnv() {
  process.env.GEMINI_API_KEY = 'test-gemini-key'
  process.env.ELEVENLABS_API_KEY = 'test-elevenlabs-key'
  process.env.ELEVENLABS_VOICE_ID = 'test-voice-id'
}

function setPublishingEnv() {
  process.env.YT_CLIENT_ID = 'test-yt-client-id'
  process.env.YT_CLIENT_SECRET = 'test-yt-client-secret'
  process.env.YT_REFRESH_TOKEN = 'test-yt-refresh-token'
  process.env.META_PAGE_TOKEN = 'test-meta-page-token'
  process.env.FACEBOOK_PAGE_ID = 'test-fb-page-id'
  process.env.INSTAGRAM_ACCOUNT_ID = 'test-ig-account-id'
}

function setAllProviderEnv() {
  setGenerationEnv()
  setPublishingEnv()
}

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function binaryResponse(
  bytes,
  { status = 200, contentType = 'application/octet-stream', headers = {} } = {},
) {
  return new Response(bytes, {
    status,
    headers: { 'Content-Type': contentType, ...headers },
  })
}

let fetchRouter = async (url) => {
  throw new Error('Unexpected outbound network request blocked in tests: ' + String(url))
}

function installFetchGuard() {
  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url
    return fetchRouter(url, init)
  }
}

function requestLocal(port, { method = 'GET', pathname = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const origin = `http://127.0.0.1:${port}`
    const finalHeaders = {
      host: `127.0.0.1:${port}`,
      ...(method !== 'GET' ? { origin, 'x-studio-action': '1' } : {}),
      ...headers,
    }
    for (const [k, v] of Object.entries(finalHeaders)) {
      if (v === undefined) delete finalHeaders[k]
    }
    const req = http.request(
      { hostname: '127.0.0.1', port, path: pathname, method, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const buffer = Buffer.concat(chunks)
          const contentType = res.headers['content-type'] || ''
          let json
          if (contentType.includes('application/json') && buffer.length) {
            json = JSON.parse(buffer.toString('utf8'))
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buffer,
            text: buffer.toString('utf8'),
            json,
          })
        })
      },
    )
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function postJson(port, pathname, payload, headers = {}) {
  return requestLocal(port, {
    method: 'POST',
    pathname,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  })
}

async function startStudioServer(options = {}) {
  const ownsRoot = !options.root
  const root = options.root || mkdtempSync(path.join(os.tmpdir(), 'channel-studio-root-'))
  const server = createStudio({ authorize: () => true, ...options, root })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    root,
    port,
    server,
    async close({ removeRoot = ownsRoot } = {}) {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
      if (removeRoot) rmSync(root, { recursive: true, force: true })
    },
  }
}

async function waitForJob(port, jobId, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let lastJob
  while (Date.now() < deadline) {
    const res = await requestLocal(port, { pathname: '/api/studio' })
    assert.equal(res.status, 200)
    const job = res.json.jobs.find((item) => item.id === jobId)
    lastJob = job
    if (job && predicate(job)) return job
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for job ' + jobId + '. Last state: ' + JSON.stringify(lastJob))
}

async function probeMedia(filePath) {
  const { stdout } = await exec(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { windowsHide: true },
  )
  return JSON.parse(stdout)
}

function createProviderMock(fixtures, overrides = {}) {
  const calls = []
  const handler = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const headers = Object.fromEntries(
      Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
    )
    const parsedJson =
      typeof init.body === 'string' && headers['content-type']?.includes('application/json')
        ? JSON.parse(init.body)
        : undefined
    const bodyBuffer = Buffer.isBuffer(init.body) ? init.body : undefined
    calls.push({ url, method, headers, body: init.body, json: parsedJson, buffer: bodyBuffer })

    if (overrides.before) {
      const custom = await overrides.before({
        url,
        method,
        headers,
        body: init.body,
        json: parsedJson,
        buffer: bodyBuffer,
        calls,
      })
      if (custom) return custom
    }

    if (
      url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/') &&
      url.endsWith(':generateContent')
    ) {
      if (overrides.geminiText) return overrides.geminiText({ url, headers, json: parsedJson, calls })
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: JSON.stringify(overrides.draft || SAMPLE_DRAFT) }] } }],
      })
    }

    if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
      if (overrides.geminiVideo) return overrides.geminiVideo({ url, headers, json: parsedJson, calls })
      return jsonResponse({ output_video: { data: fixtures.sourceMp4.toString('base64') } })
    }

    if (url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
      if (overrides.elevenlabs) return overrides.elevenlabs({ url, headers, json: parsedJson, calls })
      if (url.endsWith('/with-timestamps')) {
        const characters = Array.from(parsedJson.text)
        return jsonResponse({
          audio_base64: fixtures.voiceMp3.toString('base64'),
          alignment: {
            characters,
            character_start_times_seconds: characters.map((_, i) => (4 * i) / characters.length),
            character_end_times_seconds: characters.map((_, i) => (4 * (i + 1)) / characters.length),
          },
        })
      }
      return binaryResponse(fixtures.voiceMp3, { contentType: 'audio/mpeg' })
    }

    if (url === 'https://oauth2.googleapis.com/token') {
      if (overrides.youtubeToken) return overrides.youtubeToken({ url, body: init.body, calls })
      return jsonResponse({ access_token: 'mock-yt-access-token' })
    }

    if (
      url === 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status'
    ) {
      if (overrides.youtubeSession) return overrides.youtubeSession({ url, headers, json: parsedJson, calls })
      return new Response('', {
        status: 200,
        headers: { location: 'https://www.googleapis.com/upload/youtube/v3/session/yt-upload-1' },
      })
    }

    if (url === 'https://www.googleapis.com/upload/youtube/v3/session/yt-upload-1') {
      if (overrides.youtubeUpload) return overrides.youtubeUpload({ url, headers, buffer: bodyBuffer, calls })
      return jsonResponse({ id: 'yt-video-123' })
    }

    if (/^https:\/\/graph\.facebook\.com\/[^/]+\/test-ig-account-id\/media$/.test(url)) {
      if (overrides.igInit) return overrides.igInit({ url, headers, json: parsedJson, calls })
      return jsonResponse({
        id: 'ig-container-456',
        uri: 'https://rupload.facebook.com/ig-rupload/ig-container-456',
      })
    }

    if (url === 'https://rupload.facebook.com/ig-rupload/ig-container-456') {
      if (overrides.igTransfer) return overrides.igTransfer({ url, headers, buffer: bodyBuffer, calls })
      return jsonResponse({ success: true })
    }

    if (/^https:\/\/graph\.facebook\.com\/[^/]+\/ig-container-456\?fields=status_code$/.test(url)) {
      if (overrides.igStatus) return overrides.igStatus({ url, headers, calls })
      return jsonResponse({ status_code: 'FINISHED' })
    }

    if (/^https:\/\/graph\.facebook\.com\/[^/]+\/test-ig-account-id\/media_publish$/.test(url)) {
      if (overrides.igPublish) return overrides.igPublish({ url, headers, json: parsedJson, calls })
      return jsonResponse({ id: 'ig-media-789' })
    }

    if (/^https:\/\/graph\.facebook\.com\/[^/]+\/test-fb-page-id\/video_reels$/.test(url)) {
      if (overrides.fbReels) return overrides.fbReels({ url, headers, json: parsedJson, calls })
      if (parsedJson?.upload_phase === 'start') {
        return jsonResponse({
          video_id: 'fb-reel-321',
          upload_url: 'https://rupload.facebook.com/fb-rupload/fb-reel-321',
        })
      }
      if (parsedJson?.upload_phase === 'finish') {
        return jsonResponse({ success: true })
      }
    }

    if (url === 'https://rupload.facebook.com/fb-rupload/fb-reel-321') {
      if (overrides.fbTransfer) return overrides.fbTransfer({ url, headers, buffer: bodyBuffer, calls })
      return jsonResponse({ success: true })
    }

    throw new Error('Unexpected outbound network request in mock: ' + method + ' ' + url)
  }

  return { calls, handler }
}

const fixtures = {}
let fixtureDir
const activeServers = []

before(async () => {
  installFetchGuard()
  clearProviderEnv()
  fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'channel-studio-fixtures-'))

  const sourcePath = path.join(fixtureDir, 'source.mp4')
  const voicePath = path.join(fixtureDir, 'voice.mp3')
  const shortPath = path.join(fixtureDir, 'short.mp3')
  const longPath = path.join(fixtureDir, 'long.mp3')

  // Horizontal 2s clip with audio so render() proves looping, 9:16 letterbox scaling, and narration replacement.
  await exec(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x240:rate=24:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=220:duration=2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-movflags',
      '+faststart',
      sourcePath,
    ],
    { windowsHide: true },
  )

  // Valid 4s narration clip (inside the 3..90s window).
  await exec(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-c:a',
      'libmp3lame',
      '-ar',
      '44100',
      '-ac',
      '1',
      '-b:a',
      '64k',
      voicePath,
    ],
    { windowsHide: true },
  )

  // Too short (< 3s) narration clip.
  await exec(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:a',
      'libmp3lame',
      '-ar',
      '44100',
      '-ac',
      '1',
      '-b:a',
      '64k',
      shortPath,
    ],
    { windowsHide: true },
  )

  // Too long (> 90s) narration clip.
  await exec(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=24000:cl=mono',
      '-t',
      '91',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '32k',
      longPath,
    ],
    { windowsHide: true },
  )

  fixtures.sourcePath = sourcePath
  fixtures.voicePath = voicePath
  fixtures.shortPath = shortPath
  fixtures.longPath = longPath
  fixtures.sourceMp4 = readFileSync(sourcePath)
  fixtures.voiceMp3 = readFileSync(voicePath)
})

beforeEach(() => {
  clearProviderEnv()
  fetchRouter = async (url) => {
    throw new Error('Unexpected outbound network request blocked in tests: ' + String(url))
  }
})

afterEach(async () => {
  while (activeServers.length) {
    const entry = activeServers.pop()
    await entry.close()
  }
  clearProviderEnv()
})

after(() => {
  if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true })
})

describe('End-to-end production and publishing (server.mjs + providers.mjs + real FFmpeg)', () => {
  it('runs Google mode end-to-end: generates, renders real 9:16 MP4, gates on review, publishes with edited copy, and saves receipts', async () => {
    setAllProviderEnv()
    const mock = createProviderMock(fixtures)
    fetchRouter = mock.handler

    const studio = await startStudioServer()
    activeServers.push(studio)

    const initial = await requestLocal(studio.port, { pathname: '/api/studio' })
    assert.equal(initial.status, 200)
    assert.equal(initial.headers['cache-control'], 'no-store')
    assert.equal(initial.json.ffmpeg, true)
    assert.deepEqual(initial.json.connections, {
      gemini: true,
      voice: true,
      youtube: true,
      instagram: true,
      facebook: true,
    })

    const created = await postJson(studio.port, '/api/jobs', {
      topic: 'How solar panels work',
      domain: 'Everyday science explainers',
      captions: true,
      mode: 'google',
      targets: ['youtube', 'instagram', 'facebook', 'youtube'],
    })
    assert.equal(created.status, 202)
    assert.deepEqual(created.json.targets, ['youtube', 'instagram', 'facebook'])

    const reviewed = await waitForJob(studio.port, created.json.id, (job) => job.status === 'review')
    assert.equal(reviewed.stage, 'Ready for your review')
    assert.deepEqual(reviewed.copy, SAMPLE_DRAFT)
    assert.deepEqual(reviewed.receipts, {})
    assert.equal(reviewed.approvedAt, undefined)

    // Verify no publishing calls happened before explicit review approval.
    const preApprovalUrls = mock.calls.map((c) => c.url)
    const videoRequest = mock.calls.findIndex(call => call.url.endsWith('/interactions'))
    const speechRequest = mock.calls.findIndex(call => call.url.endsWith('/with-timestamps'))
    assert.ok(speechRequest >= 0 && videoRequest > speechRequest)
    assert.match(mock.calls[videoRequest].json.input, /"atSeconds":0,"phrase":"Sunlight/)
    const captions = readFileSync(path.join(studio.root, created.json.id, 'voice.ass'), 'utf8')
    assert.match(captions, /Dialogue: 0,0:00:00.00,/)
    assert.ok(captions.includes('Sunlight'))
    assert.equal(
      preApprovalUrls.some(
        (u) =>
          u.includes('googleapis.com/upload/youtube') ||
          u.includes('graph.facebook.com') ||
          u.includes('oauth2.googleapis.com'),
      ),
      false,
    )

    // Verify real rendered output on disk with ffprobe.
    const finalPath = path.join(studio.root, created.json.id, 'final.mp4')
    assert.equal(existsSync(finalPath), true)
    const info = await probeMedia(finalPath)
    const videoStream = info.streams.find((s) => s.codec_type === 'video')
    const audioStream = info.streams.find((s) => s.codec_type === 'audio')
    assert.ok(videoStream, 'rendered final.mp4 must contain a video stream')
    assert.ok(audioStream, 'rendered final.mp4 must contain an audio stream')
    assert.ok(Math.abs(Number(videoStream.duration) - Number(audioStream.duration)) < 0.1)
    assert.equal(videoStream.codec_name, 'h264')
    assert.equal(videoStream.width, 720)
    assert.equal(videoStream.height, 1280)
    assert.equal(videoStream.pix_fmt, 'yuv420p')
    assert.equal(videoStream.avg_frame_rate, '30/1')
    assert.equal(audioStream.codec_name, 'aac')
    assert.equal(Number(audioStream.sample_rate), 48000)
    assert.equal(audioStream.channels, 2)
    const duration = Number(info.format.duration)
    assert.ok(duration >= 3.8 && duration <= 4.3, `expected ~4s rendered video, got ${duration}s`)

    // Verify preview endpoint serves full MP4 and byte ranges.
    const fullPreview = await requestLocal(studio.port, { pathname: `/api/jobs/${created.json.id}/preview` })
    assert.equal(fullPreview.status, 200)
    assert.equal(fullPreview.headers['content-type'], 'video/mp4')
    assert.equal(fullPreview.headers['accept-ranges'], 'bytes')
    const finalBytes = readFileSync(finalPath)
    assert.equal(fullPreview.buffer.length, finalBytes.length)
    assert.equal(fullPreview.buffer.subarray(4, 8).toString(), 'ftyp')

    const rangePreview = await requestLocal(studio.port, {
      pathname: `/api/jobs/${created.json.id}/preview`,
      headers: { range: 'bytes=0-15' },
    })
    assert.equal(rangePreview.status, 206)
    assert.equal(rangePreview.headers['content-range'], `bytes 0-15/${finalBytes.length}`)
    assert.equal(rangePreview.buffer.length, 16)
    assert.deepEqual(rangePreview.buffer, finalBytes.subarray(0, 16))

    const track = await requestLocal(studio.port, { pathname: '/api/jobs/' + created.json.id + '/subtitles' })
    assert.equal(track.status, 200)
    assert.match(track.buffer.toString(), /00:00:00,000 --> /)
    assert.match(track.buffer.toString(), /Sunlight knocks/)
    // Approve with edited title and per-platform captions.
    const edited = {
      title: '  Solar panels explained in 15 seconds  ',
      youtube: '  Edited YouTube description #solar  ',
      instagram: '  Edited Instagram caption #solar  ',
      facebook: '  Edited Facebook caption #solar  ',
    }
    const approved = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, edited)
    assert.equal(approved.status, 202)
    assert.ok(approved.json.approvedAt)

    const submitted = await waitForJob(studio.port, created.json.id, (job) => job.status === 'submitted')
    assert.equal(submitted.stage, 'All uploads acknowledged')
    assert.deepEqual(submitted.receipts, {
      youtube: 'yt-video-123',
      instagram: 'ig-media-789',
      facebook: 'fb-reel-321',
    })
    assert.deepEqual(submitted.errors, {})

    // Verify edited copy (trimmed) was sent to every publishing provider and persisted to disk.
    const ytSessionCall = mock.calls.find((c) => c.url.includes('/upload/youtube/v3/videos'))
    assert.equal(ytSessionCall.json.snippet.title, 'Solar panels explained in 15 seconds')
    assert.equal(ytSessionCall.json.snippet.description, 'Edited YouTube description #solar')
    assert.equal(ytSessionCall.json.status.privacyStatus, 'public')
    assert.equal(ytSessionCall.json.status.containsSyntheticMedia, true)

    const ytUploadCall = mock.calls.find((c) => c.url.includes('/session/yt-upload-1'))
    assert.equal(ytUploadCall.buffer.length, finalBytes.length)

    const igInitCall = mock.calls.find((c) => c.url.endsWith('/test-ig-account-id/media'))
    assert.equal(igInitCall.json.caption, 'Edited Instagram caption #solar')
    assert.equal(igInitCall.json.media_type, 'REELS')
    assert.equal(igInitCall.json.upload_type, 'resumable')

    const igTransferCall = mock.calls.find((c) => c.url.includes('/ig-rupload/'))
    assert.equal(igTransferCall.headers.authorization, 'OAuth test-meta-page-token')
    assert.equal(igTransferCall.headers.file_size, String(finalBytes.length))
    assert.equal(igTransferCall.buffer.length, finalBytes.length)

    const fbFinishCall = mock.calls.find(
      (c) => c.url.endsWith('/test-fb-page-id/video_reels') && c.json?.upload_phase === 'finish',
    )
    assert.equal(fbFinishCall.json.title, 'Solar panels explained in 15 seconds')
    assert.equal(fbFinishCall.json.description, 'Edited Facebook caption #solar')
    assert.equal(fbFinishCall.json.video_state, 'PUBLISHED')

    const persisted = JSON.parse(readFileSync(path.join(studio.root, created.json.id, 'job.json'), 'utf8'))
    assert.equal(persisted.status, 'submitted')
    assert.equal(persisted.copy.title, 'Solar panels explained in 15 seconds')
    assert.deepEqual(persisted.receipts, submitted.receipts)
  })

  it('runs Import mode: pauses for MP4 export, rejects non-MP4 uploads, resumes without re-calling Gemini, and renders real cut', async () => {
    setGenerationEnv()
    const mock = createProviderMock(fixtures)
    fetchRouter = mock.handler

    const studio = await startStudioServer()
    activeServers.push(studio)

    const created = await postJson(studio.port, '/api/jobs', {
      topic: 'How bridges hold heavy loads',
      domain: 'Engineering shorts',
      mode: 'import',
      targets: ['youtube'],
    })
    assert.equal(created.status, 202)

    const awaiting = await waitForJob(studio.port, created.json.id, (job) => job.status === 'awaiting source')
    assert.equal(awaiting.stage, 'Attach the exported video')
    assert.equal(mock.calls.filter((c) => c.url.includes(':generateContent')).length, 1)
    assert.equal(mock.calls.filter((c) => c.url.includes('/interactions')).length, 0)
    assert.equal(mock.calls.filter((c) => c.url.includes('elevenlabs')).length, 0)

    // Preview and approve must remain unavailable before render completes.
    const blockedPreview = await requestLocal(studio.port, {
      pathname: `/api/jobs/${created.json.id}/preview`,
    })
    assert.equal(blockedPreview.status, 405)

    // Uploading invalid bytes fails with 400 and restores awaiting source status.
    const invalidUpload = await requestLocal(studio.port, {
      method: 'POST',
      pathname: `/api/jobs/${created.json.id}/source`,
      headers: { 'content-type': 'video/mp4' },
      body: Buffer.from('not-a-valid-mp4-header'),
    })
    assert.equal(invalidUpload.status, 400)
    assert.equal(invalidUpload.json.error, 'Choose an MP4 export.')
    const incomplete = await requestLocal(studio.port, {
      method: 'POST',
      pathname: `/api/jobs/${created.json.id}/source`,
      headers: { 'content-type': 'video/mp4' },
      body: fixtures.sourceMp4.subarray(0, 32),
    })
    assert.equal(incomplete.status, 400)
    assert.equal(existsSync(path.join(studio.root, created.json.id, 'source.tmp')), false)

    const stillAwaiting = await waitForJob(
      studio.port,
      created.json.id,
      (job) => job.status === 'awaiting source',
    )
    assert.equal(stillAwaiting.status, 'awaiting source')

    // Uploading valid MP4 triggers narration + real FFmpeg render without re-calling Gemini text.
    const validUpload = await requestLocal(studio.port, {
      method: 'POST',
      pathname: `/api/jobs/${created.json.id}/source`,
      headers: { 'content-type': 'video/mp4' },
      body: fixtures.sourceMp4,
    })
    assert.equal(validUpload.status, 202)

    const reviewed = await waitForJob(studio.port, created.json.id, (job) => job.status === 'review')
    assert.equal(reviewed.stage, 'Ready for your review')
    assert.equal(mock.calls.filter((c) => c.url.includes(':generateContent')).length, 1)
    assert.equal(mock.calls.filter((c) => c.url.includes('/interactions')).length, 0)
    assert.equal(mock.calls.filter((c) => c.url.includes('elevenlabs')).length, 1)

    const preview = await requestLocal(studio.port, { pathname: `/api/jobs/${created.json.id}/preview` })
    assert.equal(preview.status, 200)
    assert.equal(preview.buffer.subarray(4, 8).toString(), 'ftyp')
  })
})

describe('Review gating, approval validation and concurrency guards', () => {
  it('blocks approve and retry before review, enforces target account readiness, validates copy limits, and blocks concurrent double-approve', async () => {
    setGenerationEnv()

    let releaseGenerate
    let uploadInvocations = 0
    const studio = await startStudioServer({
      generate: async (job, folder, save) => {
        job.copy = { ...SAMPLE_DRAFT }
        save()
        await new Promise((resolve) => {
          releaseGenerate = resolve
        })
        writeFileSync(path.join(folder, 'final.mp4'), fixtures.sourceMp4)
        job.status = 'review'
        job.stage = 'Ready for your review'
        save()
      },
      upload: async (platform) => {
        uploadInvocations += 1
        await new Promise((resolve) => setTimeout(resolve, 60))
        return `${platform}-rcpt-${uploadInvocations}`
      },
    })
    activeServers.push(studio)

    // Job creation succeeds even though publishing accounts are not configured yet.
    const created = await postJson(studio.port, '/api/jobs', {
      topic: 'Review gating test',
      domain: 'QA',
      mode: 'google',
      targets: ['youtube', 'instagram'],
    })
    assert.equal(created.status, 202)

    // While producing, neither approve nor retry nor preview is permitted.
    const approveTooEarly = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, SAMPLE_DRAFT)
    assert.equal(approveTooEarly.status, 409)
    const retryTooEarly = await postJson(studio.port, `/api/jobs/${created.json.id}/retry`, {})
    assert.equal(retryTooEarly.status, 409)
    assert.equal(uploadInvocations, 0)

    // Finish production and reach review stage.
    releaseGenerate()
    await waitForJob(studio.port, created.json.id, (job) => job.status === 'review')

    // Retry is still blocked at review stage (must approve first).
    const retryAtReview = await postJson(studio.port, `/api/jobs/${created.json.id}/retry`, {})
    assert.equal(retryAtReview.status, 409)

    // Approve is blocked until all selected target accounts are configured.
    const missingAccounts = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, SAMPLE_DRAFT)
    assert.equal(missingAccounts.status, 409)
    assert.match(missingAccounts.json.error, /Configure each selected publishing account first/)
    assert.equal(uploadInvocations, 0)

    // Configure YouTube only -> still blocked because Instagram is selected.
    process.env.YT_CLIENT_ID = 'yt-id'
    process.env.YT_CLIENT_SECRET = 'yt-sec'
    process.env.YT_REFRESH_TOKEN = 'yt-ref'
    const partiallyConfigured = await postJson(
      studio.port,
      `/api/jobs/${created.json.id}/approve`,
      SAMPLE_DRAFT,
    )
    assert.equal(partiallyConfigured.status, 409)

    // Configure Instagram as well.
    process.env.META_PAGE_TOKEN = 'meta-tok'
    process.env.INSTAGRAM_ACCOUNT_ID = 'ig-id'

    // Copy validation checks.
    const emptyTitle = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, {
      ...SAMPLE_DRAFT,
      title: '   ',
    })
    assert.equal(emptyTitle.status, 400)
    assert.match(emptyTitle.json.error, /title/)

    const longTitle = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, {
      ...SAMPLE_DRAFT,
      title: 'a'.repeat(101),
    })
    assert.equal(longTitle.status, 400)
    assert.match(longTitle.json.error, /title/)

    const longInstagram = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, {
      ...SAMPLE_DRAFT,
      instagram: 'b'.repeat(2201),
    })
    assert.equal(longInstagram.status, 400)
    assert.match(longInstagram.json.error, /instagram/)

    const longYoutube = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, {
      ...SAMPLE_DRAFT,
      youtube: 'c'.repeat(4501),
    })
    assert.equal(longYoutube.status, 400)
    assert.match(longYoutube.json.error, /youtube/)
    assert.equal(uploadInvocations, 0)

    // Fire two concurrent approve requests: exactly one must win with 202, the other gets 409.
    const [firstApprove, secondApprove] = await Promise.all([
      postJson(studio.port, `/api/jobs/${created.json.id}/approve`, SAMPLE_DRAFT),
      postJson(studio.port, `/api/jobs/${created.json.id}/approve`, SAMPLE_DRAFT),
    ])
    const statuses = [firstApprove.status, secondApprove.status].sort((a, b) => a - b)
    assert.deepEqual(statuses, [202, 409])

    const submitted = await waitForJob(studio.port, created.json.id, (job) => job.status === 'submitted')
    assert.equal(uploadInvocations, 2)
    assert.ok(submitted.receipts.youtube)
    assert.ok(submitted.receipts.instagram)

    // Cannot approve or retry again once submitted.
    assert.equal(
      (await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, SAMPLE_DRAFT)).status,
      409,
    )
    assert.equal((await postJson(studio.port, `/api/jobs/${created.json.id}/retry`, {})).status, 409)
  })
})

describe('Retry, resume, receipt preservation and worker restart recovery', () => {
  it('preserves confirmed receipts on partial failure and retries only unconfirmed platforms without duplicate uploads', async () => {
    setAllProviderEnv()
    const uploadAttempts = { youtube: 0, instagram: 0, facebook: 0 }
    let failInstagram = true

    const studio = await startStudioServer({
      generate: async (job, folder, save) => {
        job.copy = { ...SAMPLE_DRAFT }
        writeFileSync(path.join(folder, 'final.mp4'), fixtures.sourceMp4)
        job.status = 'review'
        job.stage = 'Ready for your review'
        save()
      },
      upload: async (platform) => {
        uploadAttempts[platform] += 1
        if (platform === 'instagram' && failInstagram) {
          throw new Error('graph.facebook.com returned 500. Temporary Meta outage')
        }
        return `${platform}-receipt-${uploadAttempts[platform]}`
      },
    })
    activeServers.push(studio)

    const created = await postJson(studio.port, '/api/jobs', {
      topic: 'Partial delivery retry',
      domain: 'Distribution',
      mode: 'google',
      targets: ['youtube', 'instagram', 'facebook'],
    })
    await waitForJob(studio.port, created.json.id, (job) => job.status === 'review')

    const approved = await postJson(studio.port, `/api/jobs/${created.json.id}/approve`, SAMPLE_DRAFT)
    assert.equal(approved.status, 202)

    const checkDelivery = await waitForJob(
      studio.port,
      created.json.id,
      (job) => job.status === 'check delivery',
    )
    assert.equal(checkDelivery.stage, 'Check channels before retrying')
    assert.deepEqual(checkDelivery.receipts, {
      youtube: 'youtube-receipt-1',
      facebook: 'facebook-receipt-1',
    })
    assert.equal(checkDelivery.errors.instagram, 'graph.facebook.com returned 500. Temporary Meta outage')
    assert.equal(checkDelivery.errors.youtube, undefined)
    assert.equal(checkDelivery.errors.facebook, undefined)
    assert.deepEqual(uploadAttempts, { youtube: 1, instagram: 1, facebook: 1 })

    // Retry delivery once Instagram recovers: YouTube & Facebook must be skipped.
    failInstagram = false
    const retried = await postJson(studio.port, `/api/jobs/${created.json.id}/retry`, {})
    assert.equal(retried.status, 202)

    const submitted = await waitForJob(studio.port, created.json.id, (job) => job.status === 'submitted')
    assert.equal(submitted.stage, 'All uploads acknowledged')
    assert.deepEqual(uploadAttempts, { youtube: 1, instagram: 2, facebook: 1 })
    assert.deepEqual(submitted.receipts, {
      youtube: 'youtube-receipt-1',
      instagram: 'instagram-receipt-2',
      facebook: 'facebook-receipt-1',
    })
    assert.deepEqual(submitted.errors, {})
  })

  it('resumes failed generation by reusing persisted script and video assets', async () => {
    setGenerationEnv()
    let elevenLabsFailuresRemaining = 1
    const mock = createProviderMock(fixtures, {
      elevenlabs: () => {
        if (elevenLabsFailuresRemaining > 0) {
          elevenLabsFailuresRemaining -= 1
          return jsonResponse({ detail: { message: 'Voice service busy' } }, { status: 503 })
        }
        return binaryResponse(fixtures.voiceMp3, { contentType: 'audio/mpeg' })
      },
    })
    fetchRouter = mock.handler

    const studio = await startStudioServer()
    activeServers.push(studio)

    const created = await postJson(studio.port, '/api/jobs', {
      topic: 'Resume after narration error',
      domain: 'Reliability',
      mode: 'google',
      targets: ['youtube'],
    })

    const failed = await waitForJob(studio.port, created.json.id, (job) => job.status === 'failed')
    assert.match(failed.error, /api\.elevenlabs\.io returned 503\. Voice service busy/)
    assert.equal(existsSync(path.join(studio.root, created.json.id, 'source.mp4')), true)
    assert.equal(existsSync(path.join(studio.root, created.json.id, 'voice.mp3')), false)

    // Resume must skip Gemini text and video generation, call ElevenLabs once more, and finish render.
    const resumed = await postJson(studio.port, `/api/jobs/${created.json.id}/resume`, {})
    assert.equal(resumed.status, 202)

    const reviewed = await waitForJob(studio.port, created.json.id, (job) => job.status === 'review')
    assert.equal(reviewed.error, '')
    assert.equal(mock.calls.filter((c) => c.url.includes(':generateContent')).length, 1)
    assert.equal(mock.calls.filter((c) => c.url.includes('/interactions')).length, 1)
    assert.equal(mock.calls.filter((c) => c.url.includes('elevenlabs')).length, 2)
    assert.equal(existsSync(path.join(studio.root, created.json.id, 'final.mp4')), true)
  })

  it('recovers interrupted producing, receiving and publishing jobs across worker restarts', async () => {
    setAllProviderEnv()
    const sharedRoot = mkdtempSync(path.join(os.tmpdir(), 'channel-studio-recovery-'))

    const producingId = '11111111-1111-4111-8111-111111111111'
    const receivingId = '22222222-2222-4222-8222-222222222222'
    const publishingId = '33333333-3333-4333-8333-333333333333'
    const unapprovedPublishingId = '44444444-4444-4444-8444-444444444444'

    for (const id of [producingId, receivingId, publishingId, unapprovedPublishingId]) {
      mkdirSync(path.join(sharedRoot, id), { recursive: true })
    }

    writeFileSync(
      path.join(sharedRoot, producingId, 'job.json'),
      JSON.stringify({
        id: producingId,
        created: '2026-12-14T10:00:00.000Z',
        topic: 'Interrupted generation',
        domain: 'Recovery',
        mode: 'google',
        targets: ['youtube'],
        status: 'producing',
        stage: 'Recording narration',
        copy: SAMPLE_DRAFT,
        receipts: {},
        errors: {},
      }),
    )

    writeFileSync(
      path.join(sharedRoot, receivingId, 'job.json'),
      JSON.stringify({
        id: receivingId,
        created: '2026-12-14T10:01:00.000Z',
        topic: 'Interrupted upload',
        domain: 'Recovery',
        mode: 'import',
        targets: ['youtube'],
        status: 'receiving',
        stage: 'Attach the exported video',
        copy: SAMPLE_DRAFT,
        receipts: {},
        errors: {},
      }),
    )

    writeFileSync(path.join(sharedRoot, publishingId, 'final.mp4'), fixtures.sourceMp4)
    writeFileSync(
      path.join(sharedRoot, publishingId, 'job.json'),
      JSON.stringify({
        id: publishingId,
        created: '2026-12-14T10:02:00.000Z',
        topic: 'Interrupted delivery',
        domain: 'Recovery',
        mode: 'google',
        targets: ['youtube', 'facebook'],
        status: 'publishing',
        stage: 'Uploading to facebook',
        approvedAt: '2026-12-14T10:03:00.000Z',
        copy: SAMPLE_DRAFT,
        receipts: { youtube: 'yt-existing-receipt' },
        errors: {},
      }),
    )

    writeFileSync(path.join(sharedRoot, unapprovedPublishingId, 'final.mp4'), fixtures.sourceMp4)
    writeFileSync(
      path.join(sharedRoot, unapprovedPublishingId, 'job.json'),
      JSON.stringify({
        id: unapprovedPublishingId,
        created: '2026-12-14T10:04:00.000Z',
        topic: 'Unapproved interrupted delivery',
        domain: 'Recovery',
        mode: 'google',
        targets: ['facebook'],
        status: 'publishing',
        stage: 'Uploading to facebook',
        copy: SAMPLE_DRAFT,
        receipts: {},
        errors: {},
      }),
    )

    const uploadedPlatforms = []
    const studio = await startStudioServer({
      root: sharedRoot,
      generate: async (job, folder, save) => {
        writeFileSync(path.join(folder, 'final.mp4'), fixtures.sourceMp4)
        job.status = 'review'
        job.stage = 'Ready for your review'
        save()
      },
      upload: async (platform) => {
        uploadedPlatforms.push(platform)
        return `${platform}-recovered-receipt`
      },
    })
    activeServers.push({ close: () => studio.close({ removeRoot: true }) })

    const snapshot = await requestLocal(studio.port, { pathname: '/api/studio' })
    const byId = Object.fromEntries(snapshot.json.jobs.map((j) => [j.id, j]))

    assert.equal(byId[producingId].status, 'failed')
    assert.equal(byId[producingId].error, 'Worker restarted. Resume to use completed assets.')
    assert.equal(byId[receivingId].status, 'failed')
    assert.equal(byId[receivingId].error, 'Worker restarted. Resume to use completed assets.')
    assert.equal(byId[publishingId].status, 'check delivery')
    assert.equal(
      byId[publishingId].error,
      'Worker restarted during delivery. Check the destination before retrying.',
    )
    assert.equal(byId[unapprovedPublishingId].status, 'check delivery')

    // Interrupted producing job can be resumed.
    const resumed = await postJson(studio.port, `/api/jobs/${producingId}/resume`, {})
    assert.equal(resumed.status, 202)
    await waitForJob(studio.port, producingId, (job) => job.status === 'review')

    // Interrupted approved publishing job skips already-receipted YouTube and delivers Facebook only.
    const retried = await postJson(studio.port, `/api/jobs/${publishingId}/retry`, {})
    assert.equal(retried.status, 202)
    const finished = await waitForJob(studio.port, publishingId, (job) => job.status === 'submitted')
    assert.deepEqual(uploadedPlatforms, ['facebook'])
    assert.deepEqual(finished.receipts, {
      youtube: 'yt-existing-receipt',
      facebook: 'facebook-recovered-receipt',
    })

    // Unapproved interrupted publishing job cannot bypass review gating via /retry.
    const blockedRetry = await postJson(studio.port, `/api/jobs/${unapprovedPublishingId}/retry`, {})
    assert.equal(blockedRetry.status, 409)
  })
})

describe('HTTP security guards, input validation and error handling (worker/server.mjs)', () => {
  it('restricts scripts and rejects invalid request formats without echoing private input', async () => {
    const studio = await startStudioServer()
    activeServers.push(studio)
    const { port } = studio
    const response = await requestLocal(port, { pathname: '/api/studio' })
    assert.equal(response.headers['x-content-type-options'], 'nosniff')
    assert.match(response.headers['content-security-policy'], /script-src 'self' https:\/\/accounts.google.com\/gsi\/client;/)
    const malformed = await requestLocal(port, {
      method: 'POST', pathname: '/api/connections',
      headers: { 'content-type': 'application/json' }, body: 'unfinished private setting',
    })
    assert.equal(malformed.json.error, 'Invalid JSON.')
    const wrongType = await postJson(port, '/api/jobs', {}, { 'content-type': 'text/plain' })
    assert.equal(wrongType.status, 415)
    assert.equal((await postJson(port, '/api/jobs', { topic: ['example'] })).status, 400)
  })
  it('enforces local Host, same-origin CSRF header, request validation, range bounds, and path traversal checks', async () => {
    const studio = await startStudioServer()
    activeServers.push(studio)

    // Non-local Host header is rejected.
    const badHost = await requestLocal(studio.port, {
      pathname: '/api/studio',
      headers: { host: 'evil.example:4180' },
    })
    assert.equal(badHost.status, 403)
    assert.equal(badHost.json.error, 'Local access required.')

    // Non-GET without matching Origin or x-studio-action header is rejected.
    const missingActionHeader = await requestLocal(studio.port, {
      method: 'POST',
      pathname: '/api/jobs',
      headers: { 'x-studio-action': undefined, 'content-type': 'application/json' },
      body: JSON.stringify({ topic: 'Test', domain: '', mode: 'google', targets: ['youtube'] }),
    })
    assert.equal(missingActionHeader.status, 403)
    assert.equal(missingActionHeader.json.error, 'Open the local studio to continue.')

    const wrongOrigin = await requestLocal(studio.port, {
      method: 'POST',
      pathname: '/api/jobs',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ topic: 'Test', domain: '', mode: 'google', targets: ['youtube'] }),
    })
    assert.equal(wrongOrigin.status, 403)

    // Missing Gemini/ElevenLabs credentials returns 409 before creating a job.
    const missingEnv = await postJson(studio.port, '/api/jobs', {
      topic: 'Test topic',
      domain: '',
      mode: 'google',
      targets: ['youtube'],
    })
    assert.equal(missingEnv.status, 409)
    assert.match(missingEnv.json.error, /Configure Gemini, ElevenLabs and FFmpeg/)

    setGenerationEnv()

    // Input validation checks.
    assert.equal(
      (
        await postJson(studio.port, '/api/jobs', {
          topic: '   ',
          domain: '',
          mode: 'google',
          targets: ['youtube'],
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await postJson(studio.port, '/api/jobs', {
          topic: 'x'.repeat(501),
          domain: '',
          mode: 'google',
          targets: ['youtube'],
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await postJson(studio.port, '/api/jobs', {
          topic: 'ok',
          domain: 'y'.repeat(501),
          mode: 'google',
          targets: ['youtube'],
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await postJson(studio.port, '/api/jobs', {
          topic: 'ok',
          domain: '',
          mode: 'unknown',
          targets: ['youtube'],
        })
      ).status,
      400,
    )
    assert.equal(
      (await postJson(studio.port, '/api/jobs', { topic: 'ok', domain: '', mode: 'google', targets: [] }))
        .status,
      400,
    )
    assert.equal(
      (
        await postJson(studio.port, '/api/jobs', {
          topic: 'ok',
          domain: '',
          mode: 'google',
          targets: ['tiktok'],
        })
      ).status,
      400,
    )

    // Oversized JSON request body (> 16384 bytes) returns 413.
    const oversized = await requestLocal(studio.port, {
      method: 'POST',
      pathname: '/api/jobs',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: 'z'.repeat(17000), mode: 'google', targets: ['youtube'] }),
    })
    assert.equal(oversized.status, 413)

    // Unknown job ID, unknown API endpoint, wrong HTTP method, and static path traversal.
    const unknownJob = await postJson(
      studio.port,
      '/api/jobs/00000000-0000-4000-8000-000000000000/resume',
      {},
    )
    assert.equal(unknownJob.status, 404)
    assert.equal(unknownJob.json.error, 'Job unavailable.')

    const unknownApi = await requestLocal(studio.port, { pathname: '/api/does-not-exist' })
    assert.equal(unknownApi.status, 404)
    assert.equal(unknownApi.json.error, 'Unknown endpoint.')

    const normalizedOutside = await requestLocal(studio.port, { pathname: '/%2e%2e/package.json' })
    assert.equal(normalizedOutside.status, 404)

    const traversal = await requestLocal(studio.port, { pathname: '/%2e%2e%2fpackage.json' })
    assert.equal(traversal.status, 403)
    assert.equal(traversal.json.error, 'Invalid path.')

    // Invalid Range header on preview returns 416.
    const reviewJobId = '55555555-5555-4555-8555-555555555555'
    mkdirSync(path.join(studio.root, reviewJobId), { recursive: true })
    writeFileSync(path.join(studio.root, reviewJobId, 'final.mp4'), fixtures.sourceMp4)
    writeFileSync(
      path.join(studio.root, reviewJobId, 'job.json'),
      JSON.stringify({
        id: reviewJobId,
        created: '2026-12-14T11:00:00.000Z',
        topic: 'Range test',
        domain: '',
        mode: 'google',
        targets: ['youtube'],
        status: 'review',
        stage: 'Ready for your review',
        copy: SAMPLE_DRAFT,
        receipts: {},
        errors: {},
      }),
    )
    const studio2 = await startStudioServer({ root: studio.root })
    activeServers.push(studio2)

    const badRange = await requestLocal(studio2.port, {
      pathname: `/api/jobs/${reviewJobId}/preview`,
      headers: { range: 'bytes=999999999-999999999' },
    })
    assert.equal(badRange.status, 416)
    const malformedRange = await requestLocal(studio2.port, {
      pathname: `/api/jobs/${reviewJobId}/preview`,
      headers: { range: 'items=0-5' },
    })
    assert.equal(malformedRange.status, 416)
  })
})

describe('Provider unit and edge-case tests (worker/providers.mjs)', () => {
  it('exposes expected credential requirements per provider', () => {
    assert.deepEqual(requirements, {
      gemini: ['GEMINI_API_KEY'],
      voice: ['ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID'],
      youtube: ['YT_CLIENT_ID', 'YT_CLIENT_SECRET', 'YT_REFRESH_TOKEN'],
      instagram: ['META_PAGE_TOKEN', 'INSTAGRAM_ACCOUNT_ID'],
      facebook: ['META_PAGE_TOKEN', 'FACEBOOK_PAGE_ID'],
    })
  })

  it('filters Gemini thought parts, supports steps[].content video payload, and honors custom model env vars', async () => {
    setGenerationEnv()
    process.env.GEMINI_TEXT_MODEL = 'gemini-custom-text'
    process.env.GEMINI_VIDEO_MODEL = 'gemini-custom-video'
    process.env.ELEVENLABS_MODEL = 'eleven_turbo_v2_5'

    const mock = createProviderMock(fixtures, {
      geminiText: () => {
        const serialized = JSON.stringify(SAMPLE_DRAFT)
        const mid = Math.floor(serialized.length / 2)
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning not valid json {{{' },
                  { text: serialized.slice(0, mid) },
                  { text: serialized.slice(mid) },
                ],
              },
            },
          ],
        })
      },
      geminiVideo: () =>
        jsonResponse({
          steps: [
            { content: [{ type: 'text', text: 'storyboard note' }] },
            { content: [{ type: 'video', data: fixtures.sourceMp4.toString('base64') }] },
          ],
        }),
    })
    fetchRouter = mock.handler

    const workDir = mkdtempSync(path.join(os.tmpdir(), 'channel-studio-prepare-'))
    try {
      const stages = []
      const job = { topic: 'Thought filtering', domain: 'Testing', mode: 'google' }
      await prepare(job, workDir, () => stages.push(job.stage))

      assert.equal(job.status, 'review')
      assert.equal(existsSync(path.join(workDir, 'final.mp4')), true)
      assert.ok(stages.includes('Writing script and captions'))
      assert.ok(stages.includes('Generating vertical footage'))
      assert.ok(stages.includes('Recording narration'))
      assert.ok(stages.includes('Editing final cut'))
      assert.ok(stages.includes('Ready for your review'))

      const textCall = mock.calls.find((c) => c.url.includes(':generateContent'))
      assert.ok(textCall.url.endsWith('/models/gemini-custom-text:generateContent'))
      assert.equal(textCall.headers['x-goog-api-key'], 'test-gemini-key')

      const videoCall = mock.calls.find((c) => c.url.endsWith('/interactions'))
      assert.equal(videoCall.json.model, 'gemini-custom-video')
      assert.deepEqual(videoCall.json.response_format, {
        type: 'video',
        aspect_ratio: '9:16',
        duration: '15s',
      })

      const voiceCall = mock.calls.find((c) => c.url.includes('elevenlabs'))
      assert.equal(voiceCall.json.model_id, 'eleven_turbo_v2_5')
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('rejects incomplete Gemini drafts, missing video bytes, and empty media buffers', async () => {
    setGenerationEnv()
    const workDir = mkdtempSync(path.join(os.tmpdir(), 'channel-studio-errors-'))
    try {
      // Incomplete Gemini draft.
      fetchRouter = createProviderMock(fixtures, {
        geminiText: () =>
          jsonResponse({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ title: 'Only title' }) }] } }],
          }),
      }).handler
      await assert.rejects(
        () => prepare({ topic: 'Bad draft', domain: '', mode: 'google' }, workDir, () => {}),
        /Gemini returned an incomplete draft/,
      )

      // Missing video bytes from Google interactions API.
      fetchRouter = createProviderMock(fixtures, {
        geminiVideo: () => jsonResponse({ steps: [] }),
      }).handler
      await assert.rejects(
        () =>
          prepare({ topic: 'No video', domain: '', mode: 'google', copy: SAMPLE_DRAFT }, workDir, () => {}),
        /Google did not return video bytes/,
      )

      // Empty ElevenLabs audio payload.
      writeFileSync(path.join(workDir, 'source.mp4'), fixtures.sourceMp4)
      fetchRouter = createProviderMock(fixtures, {
        elevenlabs: () => binaryResponse(Buffer.alloc(0), { contentType: 'audio/mpeg' }),
      }).handler
      await assert.rejects(
        () =>
          prepare(
            { topic: 'Empty audio', domain: '', mode: 'google', copy: SAMPLE_DRAFT },
            workDir,
            () => {},
          ),
        /Provider returned empty media/,
      )
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('enforces 3 to 90 second narration bounds in render() using real ffprobe', async () => {
    const workDir = mkdtempSync(path.join(os.tmpdir(), 'channel-studio-render-bounds-'))
    try {
      await assert.rejects(
        () => render(fixtures.sourcePath, fixtures.shortPath, workDir),
        /Narration must last between 3 and 90 seconds/,
      )
      await assert.rejects(
        () => render(fixtures.sourcePath, fixtures.longPath, workDir),
        /Narration must last between 3 and 90 seconds/,
      )
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })

  it('validates YouTube, Facebook and Instagram error, receipt and upload-origin guards in publish()', async () => {
    setAllProviderEnv()
    process.env.META_VERSION = 'v26.0'

    // YouTube OAuth error formatting.
    fetchRouter = createProviderMock(fixtures, {
      youtubeToken: () =>
        jsonResponse({ error_description: 'Token has been expired or revoked.' }, { status: 400 }),
    }).handler
    await assert.rejects(
      () => publish('youtube', fixtures.sourcePath, SAMPLE_DRAFT),
      /oauth2\.googleapis\.com returned 400\. Token has been expired or revoked\./,
    )

    // YouTube missing resumable location header.
    fetchRouter = createProviderMock(fixtures, {
      youtubeSession: () => new Response('', { status: 200 }),
    }).handler
    await assert.rejects(
      () => publish('youtube', fixtures.sourcePath, SAMPLE_DRAFT),
      /YouTube returned no upload session/,
    )

    // YouTube missing video receipt id.
    fetchRouter = createProviderMock(fixtures, {
      youtubeUpload: () => jsonResponse({}),
    }).handler
    await assert.rejects(
      () => publish('youtube', fixtures.sourcePath, SAMPLE_DRAFT),
      /Missing YouTube receipt/,
    )

    // Meta SSRF / unexpected upload destination check (Facebook).
    fetchRouter = createProviderMock(fixtures, {
      fbReels: () => jsonResponse({ video_id: 'fb-1', upload_url: 'https://evil.example/steal-video' }),
    }).handler
    await assert.rejects(
      () => publish('facebook', fixtures.sourcePath, SAMPLE_DRAFT),
      /Unexpected Meta upload destination/,
    )

    // Meta transfer failure (Facebook).
    fetchRouter = createProviderMock(fixtures, {
      fbTransfer: () => jsonResponse({ success: false }),
    }).handler
    await assert.rejects(
      () => publish('facebook', fixtures.sourcePath, SAMPLE_DRAFT),
      /Meta did not confirm the transfer/,
    )

    // Facebook finish failure.
    fetchRouter = createProviderMock(fixtures, {
      fbReels: ({ json }) =>
        json.upload_phase === 'start'
          ? jsonResponse({
              video_id: 'fb-reel-321',
              upload_url: 'https://rupload.facebook.com/fb-rupload/fb-reel-321',
            })
          : jsonResponse({ success: false }),
    }).handler
    await assert.rejects(
      () => publish('facebook', fixtures.sourcePath, SAMPLE_DRAFT),
      /Facebook did not confirm submission/,
    )

    // Instagram unexpected upload destination.
    fetchRouter = createProviderMock(fixtures, {
      igInit: () => jsonResponse({ id: 'ig-1', uri: 'https://not-rupload.example/upload' }),
    }).handler
    await assert.rejects(
      () => publish('instagram', fixtures.sourcePath, SAMPLE_DRAFT),
      /Unexpected Meta upload destination/,
    )

    // Instagram processing ERROR & EXPIRED states.
    fetchRouter = createProviderMock(fixtures, {
      igStatus: () => jsonResponse({ status_code: 'ERROR' }),
    }).handler
    await assert.rejects(
      () => publish('instagram', fixtures.sourcePath, SAMPLE_DRAFT),
      /Instagram processing ERROR/,
    )

    fetchRouter = createProviderMock(fixtures, {
      igStatus: () => jsonResponse({ status_code: 'EXPIRED' }),
    }).handler
    await assert.rejects(
      () => publish('instagram', fixtures.sourcePath, SAMPLE_DRAFT),
      /Instagram processing EXPIRED/,
    )

    // Instagram missing receipt id on media_publish + verify META_VERSION override was used.
    const igMissingMock = createProviderMock(fixtures, {
      igPublish: () => jsonResponse({}),
    })
    fetchRouter = igMissingMock.handler
    await assert.rejects(
      () => publish('instagram', fixtures.sourcePath, SAMPLE_DRAFT),
      /Missing Instagram receipt/,
    )
    assert.ok(igMissingMock.calls.some((c) => c.url.startsWith('https://graph.facebook.com/v26.0/')))

    // Instagram polls past IN_PROGRESS until FINISHED, then calls media_publish.
    let statusPolls = 0
    const igPollMock = createProviderMock(fixtures, {
      igStatus: () => {
        statusPolls += 1
        return jsonResponse({ status_code: statusPolls === 1 ? 'IN_PROGRESS' : 'FINISHED' })
      },
    })
    fetchRouter = igPollMock.handler
    const igReceipt = await publish('instagram', fixtures.sourcePath, SAMPLE_DRAFT)
    assert.equal(igReceipt, 'ig-media-789')
    assert.equal(statusPolls, 2)
  })
})

describe('Account credentials, YouTube OAuth PKCE and optional Google tool gating', () => {
  it('validates, persists and reloads local account credentials, and blocks changes during active jobs', async () => {
    let releaseGenerate
    const studio = await startStudioServer({
      generate: async (job, folder, save) => {
        job.copy = { ...SAMPLE_DRAFT }
        save()
        await new Promise((resolve) => {
          releaseGenerate = resolve
        })
        writeFileSync(path.join(folder, 'final.mp4'), fixtures.sourceMp4)
        job.status = 'review'
        job.stage = 'Ready for your review'
        save()
      },
    })
    activeServers.push(studio)

    // Rejects unknown keys, empty values, newlines, and non-object payloads.
    assert.equal((await postJson(studio.port, '/api/connections', { UNKNOWN_KEY: 'abc' })).status, 400)
    assert.equal((await postJson(studio.port, '/api/connections', { GEMINI_API_KEY: '   ' })).status, 400)
    assert.equal(
      (await postJson(studio.port, '/api/connections', { GEMINI_API_KEY: 'line1\nline2' })).status,
      400,
    )
    assert.equal((await postJson(studio.port, '/api/connections', ['GEMINI_API_KEY'])).status, 400)

    // Saves valid credentials atomically to isolated root/accounts.json.
    const saved = await postJson(studio.port, '/api/connections', {
      GEMINI_API_KEY: 'saved-gemini-key',
      ELEVENLABS_API_KEY: 'saved-elevenlabs-key',
      ELEVENLABS_VOICE_ID: 'saved-voice-id',
    })
    assert.equal(saved.status, 200)
    assert.deepEqual(saved.json, { saved: true })

    const accountsPath = path.join(studio.root, 'accounts.json')
    assert.equal(existsSync(accountsPath), true)
    assert.equal(JSON.parse(readFileSync(accountsPath, 'utf8')).GEMINI_API_KEY, 'saved-gemini-key')

    const status = await requestLocal(studio.port, { pathname: '/api/studio' })
    assert.equal(status.json.connections.gemini, true)
    assert.equal(status.json.connections.voice, true)
    assert.equal(typeof status.json.googleTools.flow, 'boolean')
    assert.equal(typeof status.json.googleTools.notebooklm, 'boolean')

    // Optional Google CLI tools that are not installed are gated with 409.
    for (const toolMode of ['flow', 'notebooklm']) {
      if (!status.json.googleTools[toolMode]) {
        const blocked = await postJson(studio.port, '/api/jobs', {
          topic: 'CLI gating test',
          domain: '',
          mode: toolMode,
          targets: ['youtube'],
        })
        assert.equal(blocked.status, 409)
        assert.match(blocked.json.error, /Install and sign in to the selected Google tool first/)
      }
    }

    // Credential updates are blocked while a job is actively producing.
    const created = await postJson(studio.port, '/api/jobs', {
      topic: 'Block credentials during active job',
      domain: '',
      mode: 'google',
      targets: ['youtube'],
    })
    assert.equal(created.status, 202)
    const blockedUpdate = await postJson(studio.port, '/api/connections', { GEMINI_API_KEY: 'new-key' })
    assert.equal(blockedUpdate.status, 409)
    assert.match(blockedUpdate.json.error, /Wait for active jobs before changing accounts/)

    releaseGenerate()
    await waitForJob(studio.port, created.json.id, (job) => job.status === 'review')

    // Persisted accounts.json reloads automatically on a fresh server instance even after clearing process.env.
    clearProviderEnv()
    const restarted = await startStudioServer({ root: studio.root })
    activeServers.push(restarted)
    const reloaded = await requestLocal(restarted.port, { pathname: '/api/studio' })
    assert.equal(reloaded.json.connections.gemini, true)
    assert.equal(reloaded.json.connections.voice, true)
    assert.equal(process.env.GEMINI_API_KEY, 'saved-gemini-key')
  })

  it('runs the local YouTube OAuth PKCE connect and callback flow with mocked token exchange', async () => {
    const studio = await startStudioServer()
    activeServers.push(studio)

    // Requires YT_CLIENT_ID and YT_CLIENT_SECRET first.
    const missingClient = await postJson(studio.port, '/api/youtube/connect', {})
    assert.equal(missingClient.status, 400)
    assert.match(missingClient.json.error, /Save your Google desktop OAuth client ID and secret first/)

    // Save desktop OAuth client ID & secret.
    await postJson(studio.port, '/api/connections', {
      YT_CLIENT_ID: 'desktop-client-id',
      YT_CLIENT_SECRET: 'desktop-client-secret',
    })

    // Start OAuth flow and inspect PKCE parameters.
    const started = await postJson(studio.port, '/api/youtube/connect', {})
    assert.equal(started.status, 200)
    const authUrl = new URL(started.json.url)
    assert.equal(authUrl.origin + authUrl.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
    assert.equal(authUrl.searchParams.get('client_id'), 'desktop-client-id')
    assert.equal(authUrl.searchParams.get('redirect_uri'), `http://127.0.0.1:${studio.port}/oauth/youtube`)
    assert.equal(authUrl.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube.upload')
    assert.equal(authUrl.searchParams.get('access_type'), 'offline')
    assert.equal(authUrl.searchParams.get('prompt'), 'consent')
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
    const state = authUrl.searchParams.get('state')
    const challenge = authUrl.searchParams.get('code_challenge')
    assert.ok(state && challenge)

    // Wrong state is rejected without consuming valid session.
    const wrongState = await requestLocal(studio.port, { pathname: '/oauth/youtube?state=wrong&code=abc' })
    assert.equal(wrongState.status, 400)
    assert.match(wrongState.json.error, /Session expired/)

    // Valid state + code exchanges PKCE verifier at Google token endpoint and persists YT_REFRESH_TOKEN.
    let tokenForm
    fetchRouter = async (url, init) => {
      assert.equal(url, 'https://oauth2.googleapis.com/token')
      tokenForm = new URLSearchParams(init.body)
      return jsonResponse({ access_token: 'access-1', refresh_token: 'offline-refresh-token-1' })
    }

    const callback = await requestLocal(studio.port, {
      pathname: `/oauth/youtube?state=${encodeURIComponent(state)}&code=auth-code-123`,
    })
    assert.equal(callback.status, 303)
    assert.equal(callback.headers.location, '/#/production')
    assert.equal(callback.headers['cache-control'], 'no-store')

    assert.equal(tokenForm.get('code'), 'auth-code-123')
    assert.equal(tokenForm.get('grant_type'), 'authorization_code')
    assert.equal(tokenForm.get('client_id'), 'desktop-client-id')
    assert.equal(tokenForm.get('client_secret'), 'desktop-client-secret')
    assert.equal(tokenForm.get('redirect_uri'), `http://127.0.0.1:${studio.port}/oauth/youtube`)
    const expectedChallenge = createHash('sha256').update(tokenForm.get('code_verifier')).digest('base64url')
    assert.equal(expectedChallenge, challenge)

    const status = await requestLocal(studio.port, { pathname: '/api/studio' })
    assert.equal(status.json.connections.youtube, true)
    const accounts = JSON.parse(readFileSync(path.join(studio.root, 'accounts.json'), 'utf8'))
    assert.equal(accounts.YT_REFRESH_TOKEN, 'offline-refresh-token-1')

    // Replaying the same state is rejected (single-use grant).
    const replay = await requestLocal(studio.port, {
      pathname: `/oauth/youtube?state=${encodeURIComponent(state)}&code=auth-code-123`,
    })
    assert.equal(replay.status, 400)

    // Cancelled sign-in (missing code) and missing refresh_token are both rejected cleanly.
    const retryStart = await postJson(studio.port, '/api/youtube/connect', {})
    const state2 = new URL(retryStart.json.url).searchParams.get('state')
    const cancelled = await requestLocal(studio.port, {
      pathname: `/oauth/youtube?state=${encodeURIComponent(state2)}`,
    })
    assert.equal(cancelled.status, 400)
    assert.match(cancelled.json.error, /Google sign-in was cancelled/)

    const retryStart3 = await postJson(studio.port, '/api/youtube/connect', {})
    const state3 = new URL(retryStart3.json.url).searchParams.get('state')
    fetchRouter = async () => jsonResponse({ access_token: 'access-only-no-refresh' })
    const noRefresh = await requestLocal(studio.port, {
      pathname: `/oauth/youtube?state=${encodeURIComponent(state3)}&code=auth-code-456`,
    })
    assert.equal(noRefresh.status, 400)
    assert.match(noRefresh.json.error, /Google did not issue an offline grant/)
  })
})

describe('Google CLI handoff', () => {
  it('passes the Flow shot list as a single argument and saves the returned clip', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'channel-flow-'))
    const source = path.join(root, 'source.mp4')
    try {
      const job = { mode: 'flow', copy: SAMPLE_DRAFT }
      await generateWithGoogleTool(
        job,
        source,
        () => {},
        async (tool, args) => {
          assert.equal(tool, 'gflow')
          assert.equal(args.at(-1), SAMPLE_DRAFT.visual)
          assert.ok(args.includes('9:16'))
          writeFileSync(args[args.indexOf('--out-file') + 1], fixtures.sourceMp4)
        },
      )
      assert.deepEqual(readFileSync(source), fixtures.sourceMp4)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resumes a NotebookLM wait for the same notebook and video without regenerating', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'channel-notebook-'))
    const source = path.join(root, 'source.mp4')
    const job = { id: 'video-1', topic: 'Solar', mode: 'notebooklm', copy: SAMPLE_DRAFT }
    const calls = []
    let interrupted = false
    const cli = async (tool, args) => {
      assert.equal(tool, 'notebooklm')
      calls.push(args[0])
      if (args[0] === 'create') return JSON.stringify({ notebook: { id: 'notebook-1' } })
      assert.equal(args[args.indexOf('-n') + 1], 'notebook-1')
      if (args[0] === 'generate') return JSON.stringify({ task_id: 'task-1' })
      if (args[0] === 'artifact' && !interrupted) {
        interrupted = true
        throw new Error('interrupted')
      }
      if (args[0] === 'download') {
        assert.equal(args[args.indexOf('--artifact') + 1], 'task-1')
        writeFileSync(args[2], fixtures.sourceMp4)
      }
    }
    try {
      await assert.rejects(
        generateWithGoogleTool(job, source, () => {}, cli),
        /interrupted/,
      )
      await generateWithGoogleTool(job, source, () => {}, cli)
      assert.deepEqual(calls, ['create', 'source', 'generate', 'artifact', 'artifact', 'download'])
      assert.deepEqual(readFileSync(source), fixtures.sourceMp4)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Firebase owner access', () => {
  it('enrolls only the verified owner and stores the UID after sign-in', async () => {
    const initial = await startStudioServer()
    activeServers.push(initial)
    const file = path.join(initial.root, 'firebase.json')
    const email = 'creator@example.com'
    writeFileSync(file, JSON.stringify({ email, apiKey: 'test', projectId: 'studio' }))
    const studio = await startStudioServer({ root: initial.root, authorize: undefined })
    activeServers.push(studio)
    const { port } = studio
    const calls = []
    let verified = false
    fetchRouter = async (url, options) => {
      const method = new URL(url).pathname.split(':').pop()
      calls.push(method)
      if (method === 'lookup') return jsonResponse({ users: [{ email, localId: 'owner', emailVerified: verified }] })
      if (method === 'sendOobCode') return jsonResponse({ email })
      assert.equal(JSON.parse(options.body).email, email)
      return jsonResponse({ localId: 'owner', idToken: 'secret' })
    }
    assert.equal((await postJson(port, '/api/reset', { email: 'wrong@example.com', project: 'studio' })).status, 400)
    assert.equal((await postJson(port, '/api/reset', { email, project: 'studio' })).status, 200)
    assert.deepEqual(calls, ['signUp', 'sendOobCode'])
    const login = () => postJson(port, '/api/login', { email, password: 'example' })
    assert.equal((await login()).status, 403)
    assert.equal(JSON.parse(readFileSync(file)).uid, undefined)
    verified = true
    assert.equal((await login()).status, 200)
    assert.equal(JSON.parse(readFileSync(file)).uid, 'owner')
  })

  it('locks every private endpoint by default and rejects a different Firebase UID', async () => {
    const locked = await startStudioServer({ authorize: undefined })
    activeServers.push(locked)
    for (const pathname of ['/api/studio', '/api/jobs/123/preview', '/api/jobs/123/subtitles', '/oauth/youtube']) {
      assert.equal((await requestLocal(locked.port, { pathname })).status, 401)
    }
    assert.equal((await postJson(locked.port, '/api/connections', {})).status, 401)
    const email = 'owner@example.com'
    writeFileSync(path.join(locked.root, 'firebase.json'), JSON.stringify({ email, uid: 'owner', apiKey: 'test' }))
    const server = await startStudioServer({ root: locked.root, authorize: undefined })
    activeServers.push(server)
    const { port } = server
    const login = () => postJson(port, '/api/login', { email, password: 'example' })
    fetchRouter = async () => jsonResponse({ localId: 'other', idToken: 'secret' })
    assert.equal((await login()).status, 401)
    fetchRouter = async () => jsonResponse({ localId: 'owner', idToken: 'secret' })
    const result = await login()
    assert.deepEqual(result.json, { authenticated: true })
    const cookie = result.headers['set-cookie'][0]
    assert.match(cookie, /HttpOnly/)
    const headers = { cookie: cookie.split(';')[0] }
    const studio = () => requestLocal(port, { pathname: '/api/studio', headers })
    assert.equal((await studio()).status, 200)
    await postJson(port, '/api/logout', {}, headers)
    assert.equal((await studio()).status, 401)
  })
})

describe('Daily YouTube production', () => {
  it('checks whole phrases and near repeats across punctuation and case', () => {
    assert.ok(containsPhrase('HUNZA — Valley in April', 'Hunza valley'))
    assert.ok(containsPhrase('وادی ہنزہ کی سیر', 'وادی ہنزہ'))
    assert.ok(!containsPhrase('Carpet weaving', 'car'))
    assert.ok(repeatedScript(SAMPLE_DRAFT.script.replace('Sunlight', 'Light'), [SAMPLE_DRAFT.script]))
    assert.ok(!repeatedScript('Travel tips for the Karakoram Highway', [SAMPLE_DRAFT.script]))
  })

  it('stops repeated scripts after one rewrite and before footage or speech', async () => {
    setGenerationEnv()
    const mock = createProviderMock(fixtures)
    fetchRouter = mock.handler
    const job = { topic: 'Solar power', dailyDate: '2026-12-15', mode: 'google' }
    await assert.rejects(prepare(job, fixtureDir, () => {}, [SAMPLE_DRAFT.script]), /Both scripts repeated/)
    assert.equal(mock.calls.length, 2)
    assert.ok(mock.calls.every(call => call.url.endsWith(':generateContent')))
    assert.equal(job.copy, undefined)
  })

  it('renders one captioned motion draft, requires approval and reserves a private future release across restart', async () => {
    setAllProviderEnv()
    const mock = createProviderMock(fixtures)
    fetchRouter = mock.handler
    const studio = await startStudioServer()
    activeServers.push(studio)
    const plan = { enabled: true, niche: 'Solar energy for homeowners', time: '18:00', mode: 'motion' }
    const savePlan = () => postJson(studio.port, '/api/daily', plan)
    assert.equal((await savePlan()).status, 200)
    assert.equal((await savePlan()).status, 200)
    const state = (await requestLocal(studio.port, { pathname: '/api/studio' })).json
    assert.equal(state.jobs.length, 1)
    const [job] = state.jobs
    const reviewed = await waitForJob(studio.port, job.id, j => j.status === 'review')
    assert.ok(existsSync(path.join(studio.root, job.id, 'captions.srt')))
    assert.ok(!mock.calls.some(c => c.url.includes('/upload/youtube') || c.url.endsWith('/interactions')))
    const approve = '/api/jobs/' + job.id + '/approve'
    assert.equal((await postJson(studio.port, approve, reviewed.copy)).status, 409)
    const publishAt = state.daily.nextSlot
    assert.equal((await postJson(studio.port, approve, { ...reviewed.copy, publishAt })).status, 202)
    await waitForJob(studio.port, job.id, j => j.status === 'submitted')
    const session = mock.calls.find(c => c.url.includes('/upload/youtube'))
    assert.deepEqual(session.json.status, { privacyStatus: 'private', publishAt, containsSyntheticMedia: true })
    const restarted = await startStudioServer({ root: studio.root })
    activeServers.push(restarted)
    const afterRestart = (await requestLocal(restarted.port, { pathname: '/api/studio' })).json
    assert.equal(afterRestart.jobs.length, 1)
    assert.equal(afterRestart.daily.enabled, true)
    assert.ok(afterRestart.daily.nextSlot > publishAt)
  })
})
