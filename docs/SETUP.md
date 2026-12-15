# ChannelAI Production Studio — Setup Guide & Provider Limitations

This guide covers local prerequisites, account and credential setup for every provider used by the local Node worker (`worker/server.mjs`, `worker/providers.mjs`, and `worker/google-tools.mjs`), and the current limitations of each integration.

---

## 1. Prerequisites

| Dependency | Requirement | Verify command |
| --- | --- | --- |
| **Node.js** | **24.0+** (required for `--env-file-if-exists=.env` in `npm start`, built-in `fetch`, and `node:test`) | `node -v` |
| **FFmpeg & FFprobe** | Both `ffmpeg` and `ffprobe` available on `PATH` with `libx264` and `aac` encoders | `ffmpeg -version` and `ffprobe -version` |
| **Optional: Flow CLI (`gflow`)** | Only needed if you select **Google Flow · signed-in CLI** as the video source | `gflow --version` |
| **Optional: NotebookLM CLI (`notebooklm`)** | Only needed if you select **NotebookLM · signed-in CLI** as the video source | `notebooklm --version` |

### Installing FFmpeg

- **Windows:** `winget install Gyan.FFmpeg` (restart your terminal afterward so `ffmpeg` and `ffprobe` are on `PATH`).
- **macOS:** `brew install ffmpeg`
- **Ubuntu / Debian:** `sudo apt update && sudo apt install -y ffmpeg`

---

## 2. Installing, Building, and Starting the Local Studio

The Production Desk UI talks to the local Node worker on `127.0.0.1`. Because `worker/server.mjs` serves the compiled app from `dist/` and enforces same-origin checks (`Origin` + `Host` + `x-studio-action: 1`), build the frontend before starting the worker:

```bash
npm ci
npm run build
npm start
```

The worker prints its local URL (default `http://127.0.0.1:4180`). Open that address in your browser to launch the **Production desk** (`/#/production`).

> **Note about `npm run dev`:** Vite's dev server (`http://localhost:5173`) does not proxy `/api/*` requests to the worker. Always open the local worker address printed by `npm start` when using the Production Desk.

---

## Personal sign-in

The public GitHub Pages site opens the local sign-in page. Use the same computer that runs the worker. Set up Firebase Authentication with Email/Password enabled, then create the owner in Authentication → Users. Store the account's exact Firebase UID, email and Firebase Web API key in the local, Git-ignored file `.studio/firebase.json` and restart the worker.

```json
{ "uid": "OWNER_UID", "email": "owner@example.com", "apiKey": "FIREBASE_WEB_API_KEY" }
```

Use **Set or reset password** on the sign-in page to receive a Firebase link. Only the configured UID can open the studio. Sessions expire after one hour or a worker restart. Sign out from the top bar. Scheduled production runs in the background independently of browser sign-in. Protect the Windows account and local files since someone with filesystem access can change the configuration.

## Daily YouTube schedule

1. Open the local production desk. Under **Connections → Configure accounts**, save your Google AI Studio API key, ElevenLabs API key and voice ID. Connect YouTube using a Google desktop OAuth client with YouTube Data API v3 enabled.
2. In **Daily YouTube schedule**, enter your niche, audience and narration language. Select a time in the displayed computer time zone and click **Start daily drafts**. The first draft starts immediately. Keep the worker running on an awake computer for new drafts. On Windows, run `powershell -ExecutionPolicy Bypass -File .\start-at-login.ps1` from the project folder once to start the worker now and at subsequent sign-ins.
3. Choose **Animated captions** for a locally animated background with timed narration and subtitles. **AI footage** uses a separate Gemini video API request and requires model access. The Gemini text model has a free tier. Your API project's quotas and billing govern API calls. [Gemini model pricing](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)
4. Watch the cut and check the title, claims and description. Daily titles include ElevenLabs attribution for your free plan. Keep the credit when editing. Free-plan narration is for noncommercial work and has a monthly allowance. [ElevenLabs publishing terms](https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform)
5. Click **Approve & schedule** for the displayed time. The worker reserves one daily release per local calendar date and leaves 15 minutes for uploading and processing. Late approvals move to the next available slot. YouTube handles the release after it accepts the upload, even if the computer goes offline. View or cancel an accepted schedule in YouTube Studio. [YouTube scheduling](https://developers.google.com/youtube/v3/docs/videos#status.publishAt)

Pausing stops future draft creation. Existing drafts remain available for review. A restart picks up the current day without generating a backlog for missed days. A failed render can be resumed from the production queue. For an interrupted upload, check YouTube Studio before retrying.

## 3. Storing Credentials (`.env` vs. In-App Settings)

Only the local Node worker reads provider credentials. They are never sent to the browser or committed to Git (`.env` and `.studio/` are both listed in `.gitignore`).

You can provide credentials in either of two ways:

1. **In the `.env` file (recommended for model overrides and `PORT`):**
   ```bash
   cp .env.example .env
   ```
   Fill in your values and restart `npm start` whenever `.env` changes.
2. **In the Production Desk UI (**Connections → Configure accounts**):**
   Saves any supported account keys to `.studio/accounts.json` (file mode `0600`) and applies them immediately without restarting. Blank fields keep their existing values. Updates are blocked while a job is actively `producing` or `publishing`.

> **Precedence note:** On startup, `npm start` loads `.env` first (`--env-file-if-exists=.env`), and then `worker/server.mjs` overlays any keys saved in `.studio/accounts.json` onto `process.env`. If you rotate a key in `.env` after previously saving it through the UI, update it in **Configure accounts** or remove the old entry from `.studio/accounts.json`.

### Environment Variables Reference

| Variable | Required for | Default in worker | Notes |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Script & copy generation (and `google` video mode) | *(none)* | Google AI Studio API key (`x-goog-api-key`) |
| `GEMINI_TEXT_MODEL` | Optional override | `gemini-3.5-flash-lite` | Text model for `/v1beta/models/<model>:generateContent` |
| `GEMINI_VIDEO_MODEL` | Optional override (`google` mode) | `gemini-omni-1.2-flash` | Video model for `/v1beta/interactions` |
| `ELEVENLABS_API_KEY` | Narration generation | *(none)* | ElevenLabs API key (`xi-api-key`) |
| `ELEVENLABS_VOICE_ID` | Narration generation | *(none)* | Voice ID from ElevenLabs Voices |
| `ELEVENLABS_MODEL` | Optional override | `eleven_multilingual_v2` | TTS model ID |
| `YT_CLIENT_ID` | YouTube publishing & OAuth connect | *(none)* | Google Cloud **Desktop app** OAuth Client ID |
| `YT_CLIENT_SECRET` | YouTube publishing & OAuth connect | *(none)* | Google Cloud **Desktop app** OAuth Client Secret |
| `YT_REFRESH_TOKEN` | YouTube publishing | *(none)* | Offline refresh token with `youtube.upload` scope (can be obtained via the UI's **Connect YouTube with Google** button) |
| `META_PAGE_TOKEN` | Facebook & Instagram publishing | *(none)* | Facebook Page Access Token (used for both Facebook Reels and linked Instagram Professional account) |
| `FACEBOOK_PAGE_ID` | Facebook publishing | *(none)* | Numeric Facebook Page ID |
| `INSTAGRAM_ACCOUNT_ID` | Instagram publishing | *(none)* | Numeric Instagram Professional (Business/Creator) account ID linked to the Facebook Page |
| `META_VERSION` | Optional override | `v27.0` | Meta Graph API version path segment |
| `PORT` | Optional override | `4180` | Local TCP port on `127.0.0.1` |

**Staged setup:** Generating and reviewing cuts only requires `ffmpeg`, `ffprobe`, Gemini (`GEMINI_API_KEY`), and ElevenLabs (`ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`) — plus the corresponding local CLI if you pick `flow` or `notebooklm`. Publishing credentials (`youtube`, `instagram`, `facebook`) are only required for the destinations selected when you click **Approve & publish**.

---

## 4. Account Setup by Provider

### 4.1 Google Gemini (Script, Captions, and Optional Automatic Video)

1. Open [Google AI Studio](https://aistudio.google.com/) and create an API key.
2. Add `GEMINI_API_KEY` in `.env` or **Connections → Configure accounts**.
3. Check `GEMINI_TEXT_MODEL` in `.env`. Both `.env.example` and the worker default to `gemini-3.5-flash-lite`. If your API key or region uses a different Gemini model (for example `gemini-2.5-flash`), set `GEMINI_TEXT_MODEL` explicitly in `.env`.
4. **Choosing a video source mode:**
   - `google`: Calls the Gemini Interactions API (`POST /v1beta/interactions`) with `GEMINI_VIDEO_MODEL` (default `gemini-omni-1.2-flash`) requesting a `9:16`, `15s` clip.
   - `import`: Generates the script and visual shot list with Gemini, then pauses in `awaiting source` so you can export an MP4 from Google Flow, NotebookLM, or any editor and attach it (up to 150 MB).
   - `flow` / `notebooklm`: Invokes the locally installed `gflow` or `notebooklm` CLI after Gemini writes the brief.

### 4.2 ElevenLabs (Narration Audio)

1. Sign in to [ElevenLabs](https://elevenlabs.io/) and create an API key with **Text-to-Speech** access.
2. Choose a voice in **Voices** and copy its **Voice ID**.
3. Set `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` (and optionally `ELEVENLABS_MODEL`, which defaults to `eleven_multilingual_v2`).
4. Ensure your ElevenLabs account has active character quota; failed TTS calls can be retried with **Resume production** without re-generating the script or video clip.

### 4.3 YouTube (Google Cloud Desktop OAuth + Data API v3)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **APIs & Services → Library** and enable **YouTube Data API v3**.
3. Configure **Google Auth Platform / OAuth consent screen**:
   - Choose **External** (or Internal for Workspace).
   - Add the scope `https://www.googleapis.com/auth/youtube.upload`.
   - If the app remains in **Testing** status, add your YouTube Google account under **Test users**.
4. Go to **Credentials → Create Credentials → OAuth client ID** and choose **Desktop app** (loopback redirects to `http://127.0.0.1:<port>/oauth/youtube` are supported automatically for Desktop app clients).
5. Copy the Client ID and Client Secret into `YT_CLIENT_ID` and `YT_CLIENT_SECRET` (via `.env` or **Connections → Configure accounts**).
6. Obtain `YT_REFRESH_TOKEN` using the built-in local OAuth PKCE flow:
   - Start the worker (`npm start`) and open `http://127.0.0.1:4180`.
   - In **Connections → Configure accounts**, save `YT_CLIENT_ID` and `YT_CLIENT_SECRET` if not already in `.env`, then click **Connect YouTube with Google**.
   - Approve YouTube upload access in Google's consent prompt. Google redirects back to `http://127.0.0.1:<port>/oauth/youtube`, and the worker exchanges the PKCE authorization code for an offline refresh token and saves `YT_REFRESH_TOKEN` to `.studio/accounts.json`.
   - *(Alternatively, if you already have an offline refresh token minted for the same client ID/secret with `youtube.upload` scope, paste it directly into `YT_REFRESH_TOKEN`.)*

### 4.4 Meta — Facebook Page Reels & Instagram Reels

Both Facebook and Instagram publishing use the Meta Graph API (`https://graph.facebook.com/<META_VERSION>/`) and upload video binaries to `https://rupload.facebook.com`.

1. **Account prerequisites:**
   - A **Facebook Page** you manage.
   - For Instagram: an **Instagram Professional account** (Business or Creator) linked to that Facebook Page. Personal Instagram accounts are not supported by the Instagram Content Publishing API.
2. **Meta Developer App:**
   - Create an app at [Meta for Developers](https://developers.facebook.com/) configured for **Facebook Login for Business** (or Business app type with Instagram Graph & Pages APIs).
   - Request / grant the permissions required for your target channels (typically `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`, `instagram_basic`, `instagram_content_publish`, and `business_management` as required by your Business Portfolio setup).
3. **Generate a Page Access Token (`META_PAGE_TOKEN`):**
   - Exchange your User Access Token for a long-lived token, then fetch the Page Access Token for your target Page via `GET /me/accounts` (or generate a System User token in Meta Business Suite with access to the Page and Instagram account).
4. **Find your IDs:**
   - `FACEBOOK_PAGE_ID`: The numeric ID of your Facebook Page (from `/me/accounts` or Page **About → Page transparency**).
   - `INSTAGRAM_ACCOUNT_ID`: Query `GET https://graph.facebook.com/<version>/<FACEBOOK_PAGE_ID>?fields=instagram_business_account` with your token and copy `instagram_business_account.id`.
5. **Graph API version (`META_VERSION`):**
   - Defaults to `v27.0`. Set `META_VERSION` in `.env` to match an active Graph API version supported by your Meta app if needed.

### 4.5 Optional Signed-In Google CLI Tools (`gflow` and `notebooklm`)

Install the optional clients with [uv](https://docs.astral.sh/uv/) and restart the studio.

```powershell
uv tool install gflow-cli==0.116.0
uv tool install "notebooklm-py[browser]==0.8.7"
```

Select **Sign in** beside Google Flow or NotebookLM under **Connections**. Complete the login in Chrome. The clients keep their own profiles, so an existing login can work after the worker restarts. To sign in from the terminal, use `gflow auth login --browser chrome` or `notebooklm login --browser chrome`.

The [Flow client](https://pypi.org/project/gflow-cli/0.116.0/) requests a 15-second portrait Omni clip and uses your account credits. The [NotebookLM client](https://github.com/teng-lin/notebooklm-py) creates a notebook for the production, adds the generated topic, script and visual brief as a source, then waits for a short video and downloads it. The notebook remains in your account.

---

## 5. Current Provider & Worker Limitations

Please review these current technical and platform constraints before running live productions:

### Video & Text Generation Limitations
- **Gemini model and video API availability:** `GEMINI_VIDEO_MODEL` defaults to `gemini-omni-1.2-flash` on `/v1beta/interactions` and `GEMINI_TEXT_MODEL` defaults to `gemini-3.5-flash-lite`. Access to experimental or newer Gemini text/video models depends on your Google AI Studio account tier, API enablement, and region. If automatic video generation returns an error or no video bytes, set a supported model via `GEMINI_TEXT_MODEL` / `GEMINI_VIDEO_MODEL` or switch the video source to **Import an export** (`import` mode).
- **Unofficial / external CLI risk (`flow` and `notebooklm`):** The `gflow` and `notebooklm` modes shell out to external signed-in CLI tools rather than official Google Cloud APIs. They can break due to expired browser sessions, upstream site changes, or account quotas, and NotebookLM video generation can take up to 55 minutes (`--timeout 3300`). To protect private session cookies/tokens, raw CLI stdout/stderr is deliberately excluded from job error messages.
- **ElevenLabs narration length bounds:** `render()` probes `voice.mp3` with `ffprobe` and rejects any narration shorter than **3 seconds** or longer than **90 seconds**.

### Rendering & Media Limitations
- **Fixed vertical render profile:** Every final cut is rendered locally to `720×1280` (9:16), `30 fps`, H.264 (`libx264`, `yuv420p`, GOP 60), AAC `48 kHz` stereo `160 kbps` (`+faststart`). Original source video audio is always discarded and replaced by ElevenLabs narration. Shorter source clips are looped (`-stream_loop -1`) and longer clips are trimmed (`-t`) to the exact narration duration.
- **Timed subtitles** use the [ElevenLabs character timings](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps) and FFmpeg subtitles filter. Turn them off before generation if your FFmpeg build lacks libass. Download the MP4 and SRT from the production queue.
- **Import size & container limit:** Imported exports (`POST /api/jobs/:id/source`) must be valid MP4 files (`ftyp` header at bytes 4–8) and cannot exceed **150 MB**.

### Publishing & Platform Policy Limitations
- **Immediate public publishing only:** Clicking **Approve & publish** submits the video publicly right away:
  - **YouTube** uses a private upload with a future publication time for daily cuts. One-off productions request immediate public visibility. Both set the synthetic media disclosure.
  - **Facebook:** Publishes immediately with `video_state: "PUBLISHED"`.
  - **Instagram:** Publishes immediately via `/media_publish` as soon as container processing reaches `FINISHED`.
- **YouTube quota** defaults to 100 upload calls per day. Check your project limits in Google Cloud. [YouTube quota guide](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits)
- **Meta Graph API & Instagram constraints:**
  - Instagram publishing requires an **Instagram Professional (Business or Creator)** account linked to a Facebook Page; personal Instagram accounts cannot publish via the API.
  - Publishing publicly for non-app-role accounts requires Meta App Review approval and Live mode for the relevant permissions.
  - `META_VERSION` defaults to `v27.0`; set `META_VERSION` in `.env` if your Meta app targets a different active Graph API version.
  - Meta upload destinations are strictly verified to have origin `https://rupload.facebook.com`.
  - Instagram container polling checks status up to 60 times at 5-second intervals (~5 minutes total) before timing out.
  - Short-lived Meta tokens expire quickly; always use a long-lived Page Access Token or System User token and keep it rotated.

### Local Worker & Operations Limitations
- **Single-machine, loopback-only design:** The worker binds only to `127.0.0.1` and rejects non-local `Host` headers and cross-origin `POST` requests. It is not intended to be exposed on a public network or shared across multiple users.
- **No automatic disk pruning:** Job folders (`.studio/<job-id>/` containing `job.json`, `source.mp4`, `voice.mp3`, and `final.mp4`) remain on disk until you delete them manually.
- **Restart recovery requires verification for mid-publish interruptions:** If the worker crashes or is restarted while a job is `publishing`, it recovers as `check delivery` because an upload already sent over the network might have succeeded before the receipt was written. Always check the unconfirmed channel before clicking **retry unconfirmed uploads**; channels that already have a saved receipt are automatically skipped.

---

## 6. Verification & Troubleshooting

### Safe Offline Verification (No Paid Calls)

Run the automated integration test suite before configuring real accounts or after changing worker code:

```bash
npm test
```

`worker/studio.test.mjs` runs completely offline with isolated temporary storage in the OS temp folder, blocks any unmocked outbound HTTP requests, mocks Gemini / ElevenLabs / YouTube / Meta responses, and performs a real local `ffmpeg` + `ffprobe` render.

### Common Errors

| Error message | Cause & fix |
| --- | --- |
| `Configure Gemini, ElevenLabs and FFmpeg before generating.` | `ffmpeg`/`ffprobe` is missing from `PATH`, or `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`, or `ELEVENLABS_VOICE_ID` is unset. |
| `Install and sign in to the selected Google tool first.` | You selected `flow` or `notebooklm`, but `gflow --version` or `notebooklm --version` is missing from PATH. Install it or switch to `google` or `import` mode. |
| `Configure each selected publishing account first.` | One or more destinations selected on the job are missing their required credentials (`YT_*` or `META_PAGE_TOKEN` + page/account ID). Save them before approving. |
| `Google did not return video bytes. Check the prompt, model and API access.` | The configured `GEMINI_VIDEO_MODEL` did not return video bytes for that prompt/key. Check Gemini API access or switch to `import` mode. |
| `Narration must last between 3 and 90 seconds.` | ElevenLabs returned audio shorter than 3s or longer than 90s. Regenerate or adjust the prompt/voice speed. |
| `Choose an MP4 export.` | The uploaded file in `import` mode does not have an MP4 `ftyp` header. Export standard `.mp4` (H.264/AAC) under 150 MB. |
| `Wait for active jobs before changing accounts.` | A job is currently `producing` or `publishing`. Wait for it to finish or pause before updating credentials. |
| `Open the local studio to continue.` | Cross-origin `POST` or missing `x-studio-action: 1` header. Open the app directly at `http://127.0.0.1:4180` (not via Vite on port 5173). |
