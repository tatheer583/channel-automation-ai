import { readFile, writeFile, rename, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import path from 'node:path'
import { animatedCaptions, timedShots, voicePhrases } from './voice-edit.mjs'
import { subtitles } from './subtitles.mjs'
import { repeatedScript } from '../src/lib/editorial.mjs'
import { generateWithGoogleTool } from './google-tools.mjs'

const exec = promisify(execFile)
const env = process.env
const google = 'https://generativelanguage.googleapis.com/v1beta'
const googleHeaders = () => ({ 'x-goog-api-key': env.GEMINI_API_KEY })
const json = (body, headers = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

async function request(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(600000), ...options, redirect: 'error' })
  if (!response.ok) {
    const info = await response.json().catch(() => ({}))
    let detail = String(info.error?.message || info.detail?.message || info.error_description || '')
    for (const key of Object.values(requirements).flat()) {
      if (env[key]) detail = detail.replaceAll(env[key], '[redacted]')
    }
    throw new Error(
      new URL(url).hostname + ' returned ' + response.status + '. ' + String(detail).slice(0, 400),
    )
  }
  return response
}

async function saveMedia(file, bytes) {
  if (!bytes.length) throw new Error('Provider returned empty media.')
  await writeFile(file + '.part', bytes)
  await rename(file + '.part', file)
}

export const requirements = {
  gemini: ['GEMINI_API_KEY'],
  voice: ['ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID'],
  youtube: ['YT_CLIENT_ID', 'YT_CLIENT_SECRET', 'YT_REFRESH_TOKEN'],
  instagram: ['META_PAGE_TOKEN', 'INSTAGRAM_ACCOUNT_ID'],
  facebook: ['META_PAGE_TOKEN', 'FACEBOOK_PAGE_ID'],
}

export async function prepare(job, folder, save, previousScripts = []) {
  const source = path.join(folder, 'source.mp4')
  const audio = path.join(folder, 'voice.mp3')
  const stage = (name) => {
    job.stage = name
    save()
  }
  for (let attempt = 0; !job.copy; attempt++) {
    stage(attempt ? 'Rewriting a repeated daily script' : 'Writing script and captions')
    const prompt =
      'Create an accurate short social video for this creative brief: ' +
      JSON.stringify({ topic: job.topic, domain: job.domain, avoidRecentTitles: job.recentTitles }) +
      ' Include a short viewer search phrase in a field named focusPhrase.' +
      (job.dailyDate ? ' Choose one fresh, specific angle within this niche for today. Keep the title under 75 characters.' : '') +
      (attempt ? ' The last script repeated previous material. Pick a different subject and example.' : '') +
      '. Return JSON with string fields title (max 90 characters), script (25–32 spoken words), visual (15 second shot list), youtube (searchable description), instagram and facebook (platform-specific captions). Open with a concrete hook and deliver one useful takeaway. Use the requested narration language. Lead the title and first YouTube sentence with a natural search phrase. Write a concise Instagram hook and a conversational Facebook question. Include one to three relevant hashtags per post. Avoid unsupported claims, fabricated numbers and keyword stuffing. Make the visual brief a vertical shot sequence timed to the script, with no text overlays or dialogue.'
    const result = await (
      await request(
        google + '/models/' + (env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash-lite') + ':generateContent',
        json(
          {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' },
          },
          googleHeaders(),
        ),
      )
    ).json()
    const generated = JSON.parse(
      result.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text)
        .join('') || '{}',
    )
    const draft = {}
    const limits = { title: 100, script: 1500, visual: 6000, youtube: 4500, instagram: 2200, facebook: 4500 }
    for (const [key, limit] of Object.entries(limits)) {
      const value = generated?.[key]
      if (typeof value !== 'string' || !value.trim())
        throw new Error('Gemini returned an incomplete draft. Retry generation.')
      if (value.length > limit || value.includes('\0'))
        throw new Error('Gemini returned invalid draft text. Retry generation.')
      draft[key] = value
    }
    if (typeof generated.focusPhrase === 'string') draft.focusPhrase = generated.focusPhrase.slice(0, 100)
    if (job.dailyDate) {
      if (repeatedScript(draft.script, previousScripts)) {
        if (!attempt) continue
        throw new Error('Both scripts repeated recent material. Resume for a new angle. No voice or footage requested.')
      }
      job.topic = draft.title
      draft.title = draft.title.slice(0, 80).trimEnd() + ' | elevenlabs.io'
    }
    job.copy = draft
    save()
  }
  async function recordVoice() {
    if (!existsSync(audio)) {
      stage('Recording narration')
      const response = await request(
        'https://api.elevenlabs.io/v1/text-to-speech/' +
          encodeURIComponent(env.ELEVENLABS_VOICE_ID) +
          (job.captions ? '/with-timestamps' : ''),
        json(
          { text: job.copy.script, model_id: env.ELEVENLABS_MODEL || 'eleven_multilingual_v2' },
          { 'xi-api-key': env.ELEVENLABS_API_KEY },
        ),
      )
      if (job.captions) {
        const speech = await response.json()
        const alignment = speech.alignment || speech.normalized_alignment
        if (!alignment?.characters?.length) throw new Error('ElevenLabs returned no subtitle timings.')
        const cues = subtitles(alignment)
        const phrases = voicePhrases(alignment)
        if (phrases.length) {
          await writeFile(path.join(folder, 'phrases.json'), JSON.stringify(phrases))
          await writeFile(path.join(folder, 'voice.ass'), animatedCaptions(phrases, job.mode === 'motion'))
        }
        if (!cues) throw new Error('ElevenLabs returned no subtitle timings.')
        await writeFile(path.join(folder, 'captions.srt'), cues)
        await saveMedia(audio, Buffer.from(speech.audio_base64, 'base64'))
      } else {
        await saveMedia(audio, Buffer.from(await response.arrayBuffer()))
      }
    }
  }

  const timedGoogle = job.mode === 'google' && job.captions
  if (timedGoogle) await recordVoice()
  if (!existsSync(source)) {
    if (job.mode === 'import') {
      job.status = 'awaiting source'
      stage('Attach the exported video')
      return
    }
    if (job.mode === 'motion') {
      stage('Rendering animated background')
      const temporary = path.join(folder, 'motion.mp4')
      await exec('ffmpeg', ['-nostdin','-loglevel','error','-y','-f','lavfi','-i',
        'gradients=s=360x640:r=25:c0=0x102b36:c1=0x287f79:c2=0x182743:n=3:speed=0.02',
        '-t','8','-pix_fmt','yuv420p','-c:v','libx264','-preset','veryfast',temporary],
        { timeout: 120000, windowsHide: true })
      await rename(temporary, source)
    } else if (['flow', 'notebooklm'].includes(job.mode)) {
      stage(job.mode === 'flow' ? 'Generating in Flow' : 'Generating NotebookLM overview')
      await generateWithGoogleTool(job, source, save)
    } else {
      stage('Generating vertical footage')
      const timeline = path.join(folder, 'phrases.json')
      const directions = timedGoogle && existsSync(timeline)
        ? timedShots(JSON.parse(await readFile(timeline, 'utf8')), await duration(audio))
        : ''
      const result = await (
        await request(
          google + '/interactions',
          json(
            {
              model: env.GEMINI_VIDEO_MODEL || 'gemini-omni-1.2-flash',
              input: job.copy.visual + directions,
              response_format: { type: 'video', aspect_ratio: '9:16', duration: '15s' },
            },
            googleHeaders(),
          ),
        )
      ).json()
      const clip =
        result.output_video ||
        result.steps?.flatMap((s) => s.content || []).find((p) => p.type === 'video') ||
        result.outputs?.find((p) => p.type === 'video')
      if (!clip?.data)
        throw new Error('Google did not return video bytes. Check the prompt, model and API access.')
      await saveMedia(source, Buffer.from(clip.data, 'base64'))
    }
  }
  if (!timedGoogle) await recordVoice()
  stage('Editing final cut')
  await render(source, audio, folder, job.mode)
  job.status = 'review'
  stage('Ready for your review')
}

const localVideo = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0']

export async function validateImport(file) {
  try {
    const { stdout } = await exec('ffprobe', [
      '-v', 'error', ...localVideo, '-select_streams', 'V:0',
      '-show_entries', 'stream=width,height', '-of', 'json', file,
    ], { timeout: 15000, windowsHide: true })
    const stream = JSON.parse(stdout).streams?.[0]
    return Boolean(stream && stream.width > 0 && stream.height > 0)
  } catch {
    return false
  }
}

async function duration(file) {
  const probe = await exec('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    '-protocol_whitelist', 'file',
    file,
  ], { timeout: 15000, windowsHide: true })
  return Number(probe.stdout.trim())
}

export async function render(source, audio, folder, mode) {
  const output = path.resolve(folder, 'final.mp4')
  const animated = existsSync(path.join(folder, 'voice.ass'))
  const captions = animated ? ',ass=voice.ass' : existsSync(path.join(folder, 'captions.srt'))
    ? ",subtitles=captions.srt:force_style='FontName=Arial,FontSize=13,Bold=1,Outline=1,Shadow=0,MarginV=48'"
    : ''
  const seconds = await duration(audio)
  if (!(seconds >= 3 && seconds <= 90)) throw new Error('Narration must last between 3 and 90 seconds.')
  const retime = mode === 'google' && animated
  const speed = retime ? seconds / await duration(source) : 1
  if (!(speed > 0 && Number.isFinite(speed))) throw new Error('Unable to read footage duration.')
  const video = 'setpts=(PTS-STARTPTS)*' + speed +
    ',scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30' +
    (retime ? ',tpad=stop_mode=clone:stop_duration=1' : '') + captions
  const filters = mode === 'motion'
    ? '[0:v]' + video + '[base];[1:a]aformat=channel_layouts=mono,' +
      'showwaves=s=480x100:mode=cline:rate=30:colors=0xabf7ce:scale=sqrt:draw=full,format=rgba[wave];' +
      '[base][wave]overlay=120:790:eof_action=pass[out]'
    : '[0:v]' + video + '[out]'
  await exec(
    'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      ...(retime ? [] : ['-stream_loop', '-1']),
      ...localVideo,
      '-i',
      path.resolve(source),
      '-protocol_whitelist', 'file',
      '-i',
      path.resolve(audio),
      '-map',
      '[out]',
      '-map',
      '1:a:0',
      '-filter_complex',
      filters,
      '-t',
      String(seconds),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '60',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-b:a',
      '160k',
      '-movflags',
      '+faststart',
      output,
    ],
    { cwd: folder, timeout: 600000, windowsHide: true },
  )
}

export async function publish(platform, file, copy, publishAt) {
  if (platform === 'youtube') {
    const tokens = await (
      await request('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: env.YT_CLIENT_ID,
          client_secret: env.YT_CLIENT_SECRET,
          refresh_token: env.YT_REFRESH_TOKEN,
          grant_type: 'refresh_token',
        }),
      })
    ).json()
    const headers = { Authorization: 'Bearer ' + tokens.access_token }
    const session = await request(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      json(
        {
          snippet: { title: copy.title, description: copy.youtube, categoryId: '22' },
          status: { ...(publishAt ? { privacyStatus: 'private', publishAt } : { privacyStatus: 'public' }), containsSyntheticMedia: true },
        },
        headers,
      ),
    )
    const location = session.headers.get('location')
    if (!location) throw new Error('YouTube returned no upload session.')
    if (!/^https:\/\/[a-z0-9.-]+\.googleapis\.com\//i.test(location))
      throw new Error('Unexpected YouTube upload destination.')
    const video = await (
      await request(location, {
        method: 'PUT',
        headers: { 'Content-Type': 'video/mp4' },
        body: await readFile(file),
      })
    ).json()
    if (!video.id) throw new Error('Missing YouTube receipt.')
    return video.id
  }
  const graph = 'https://graph.facebook.com/' + (env.META_VERSION || 'v27.0') + '/'
  const headers = { Authorization: 'Bearer ' + env.META_PAGE_TOKEN }
  const post = async (route, body) => (await request(graph + route, json(body, headers))).json()
  const ig = platform === 'instagram'
  const route = ig ? env.INSTAGRAM_ACCOUNT_ID + '/media' : env.FACEBOOK_PAGE_ID + '/video_reels'
  const session = await post(
    route,
    ig
      ? { media_type: 'REELS', upload_type: 'resumable', caption: copy.instagram }
      : { upload_phase: 'start' },
  )
  const upload = new URL(ig ? session.uri : session.upload_url)
  if (upload.origin !== 'https://rupload.facebook.com') throw new Error('Unexpected Meta upload destination.')
  const transfer = await request(upload, {
    method: 'POST',
    headers: {
      Authorization: 'OAuth ' + env.META_PAGE_TOKEN,
      offset: '0',
      file_size: String((await stat(file)).size),
      'Content-Type': 'application/octet-stream',
    },
    body: await readFile(file),
  })
  if ((await transfer.json()).success !== true) throw new Error('Meta did not confirm the transfer.')
  if (!ig) {
    const receipt = await post(route, {
      upload_phase: 'finish',
      video_id: session.video_id,
      video_state: 'PUBLISHED',
      description: copy.facebook,
      title: copy.title,
    })
    if (!receipt.success) throw new Error('Facebook did not confirm submission.')
    return session.video_id
  }
  for (let i = 0; i < 60; i++) {
    const status = await (await request(graph + session.id + '?fields=status_code', { headers })).json()
    if (status.status_code === 'FINISHED') {
      const result = await post(env.INSTAGRAM_ACCOUNT_ID + '/media_publish', { creation_id: session.id })
      if (!result.id) throw new Error('Missing Instagram receipt.')
      return result.id
    }
    if (['ERROR', 'EXPIRED'].includes(status.status_code))
      throw new Error('Instagram processing ' + status.status_code)
    await sleep(5000)
  }
  throw new Error('Instagram processing timed out.')
}
