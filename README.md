# ChannelAI — Local Short-Video Production Studio

**ChannelAI** is an open-source (MIT) local production studio for turning a topic brief into a narrated `9:16` vertical short, reviewing and editing the rendered cut locally, and publishing to **YouTube**, **Instagram Reels**, and **Facebook Reels** with explicit human review gating and per-channel receipt tracking.

It combines a React studio UI with a lightweight local Node.js production worker (`worker/server.mjs` + `worker/providers.mjs`) that runs FFmpeg on your machine and keeps all API keys and OAuth tokens off the browser.

> Full step-by-step account setup, credential tables, and troubleshooting live in **[docs/SETUP.md](./docs/SETUP.md)**.

---

## Daily YouTube Shorts

Open **Production desk → Daily YouTube schedule** in the local studio. Set your channel brief, language and release time once. The worker writes one new draft per local day, records the voice, renders timed captions and saves the final video for review. The default animated-caption format renders locally. Choose AI footage if your Gemini API project supports video generation.

Review the cut, edit its title and description, then choose **Approve & schedule**. YouTube receives a private upload with a future release time. The desk shows the reserved time and upload receipt. [Daily setup and account requirements](./docs/SETUP.md#daily-youtube-schedule)

## How the Production Desk Works

1. **Brief** — Enter a topic, optional channel niche/direction, video source mode, and destination platforms (`YouTube`, `Instagram`, `Facebook`).
2. **Script & captions** — Google Gemini generates structured JSON (`title`, spoken `script`, `visual` shot list, and tailored captions for YouTube, Instagram, and Facebook).
3. **Vertical footage** — Choose one of four source modes:
   - **Google Gemini (`google`)** — Automatic vertical `9:16` (`15s`) generation via Gemini Interactions API.
   - **Flow CLI (`flow`)** — Optional local signed-in `gflow` CLI generation.
   - **NotebookLM CLI (`notebooklm`)** — Optional local signed-in `notebooklm` CLI short video overview.
   - **Import export (`import`)** — Pauses with the generated visual brief so you can attach an MP4 export from Flow, NotebookLM, or any editor (up to 150 MB).
4. **Narration** — ElevenLabs records `voice.mp3` from the generated script.
5. **Local FFmpeg render** — `ffprobe` validates narration duration (`3–90s`) and `ffmpeg` renders `final.mp4` (`720×1280` 9:16, 30 fps, H.264 `yuv420p`, AAC 48 kHz stereo 160 kbps, `+faststart`), looping or trimming video to match the narration.
6. **Mandatory review gate** — Every cut stops in **`review`** (`Ready for your review`). Watch the preview (`/api/jobs/:id/preview` with byte-range scrubbing), edit the title and platform captions if desired, and click **Approve & publish**.
7. **Publishing receipts and retries** — Each destination's receipt ID is persisted to `.studio/<job-id>/job.json` as soon as it is confirmed. If any platform fails or the worker restarts mid-delivery, the job enters **`check delivery`**; retrying skips already-receipted channels so confirmed uploads are never duplicated. Failed production jobs can be resumed with **Resume production**, reusing already-generated script, footage, and audio files on disk.

---

## Quick Start

### Prerequisites

- **Node.js 24+** (`node -v`)
- **FFmpeg & FFprobe** on `PATH` (`ffmpeg -version`, `ffprobe -version`)

### Install, build, and launch

```bash
npm ci
npm run build
cp .env.example .env   # optional: edit .env now, or configure accounts inside the UI
npm start
```

Open the local address printed by the worker (default **`http://127.0.0.1:4180`**).

- **Configuring credentials:** Add keys in `.env` (restart `npm start` after editing) **or** use **Connections → Configure accounts** inside the Production Desk (saved locally to `.studio/accounts.json` with `0600` permissions and applied immediately). For YouTube, save `YT_CLIENT_ID` + `YT_CLIENT_SECRET` and click **Connect YouTube with Google** to complete the local PKCE OAuth flow.
- **Staged setup:** Generating and previewing cuts only requires FFmpeg, Gemini, and ElevenLabs (plus `gflow`/`notebooklm` if you pick those modes). Publishing accounts are only checked when you click **Approve & publish**.
- **Note on `npm run dev`:** Vite (`npm run dev`) does not proxy `/api/*`. Build and run `npm start` to use the Production Desk.

---

## Account Setup Summary

See **[docs/SETUP.md](./docs/SETUP.md)** for full step-by-step account setup instructions.

| Integration | Required variables | Optional overrides & defaults |
| --- | --- | --- |
| **Google Gemini** | `GEMINI_API_KEY` | `GEMINI_TEXT_MODEL` (`gemini-3.5-flash-lite`), `GEMINI_VIDEO_MODEL` (`gemini-omni-1.2-flash`) |
| **ElevenLabs** | `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | `ELEVENLABS_MODEL` (`eleven_multilingual_v2`) |
| **YouTube Data API v3** | `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN` | Built-in **Connect YouTube with Google** PKCE loopback flow (`http://127.0.0.1:<port>/oauth/youtube`) |
| **Facebook Reels** | `META_PAGE_TOKEN`, `FACEBOOK_PAGE_ID` | `META_VERSION` (`v27.0`) |
| **Instagram Reels** | `META_PAGE_TOKEN`, `INSTAGRAM_ACCOUNT_ID` | `META_VERSION` (`v27.0`); requires an Instagram Professional account linked to your Facebook Page |
| **Optional Google CLIs** | `gflow` and/or `notebooklm` installed on `PATH` and signed in | Detected automatically on worker startup |
| **Worker port** | — | `PORT` (`4180`) |

---

## Current Provider & Worker Limitations

An honest list of current boundaries (full details in **[docs/SETUP.md](./docs/SETUP.md#5-current-provider--worker-limitations)**):

- **Gemini video & text model access:** `gemini-omni-1.2-flash` (`/v1beta/interactions`) and `gemini-3.5-flash-lite` depend on your Google AI Studio access, region, and account tier. Override `GEMINI_TEXT_MODEL` / `GEMINI_VIDEO_MODEL` in `.env` or use **`import` mode** (attach an exported MP4 up to 150 MB) when automatic video generation is unavailable.
- **Unofficial CLI modes (`flow` / `notebooklm`):** Rely on externally installed, signed-in `gflow` / `notebooklm` CLIs rather than official Google Cloud APIs. They can break on session expiration or upstream changes, and raw CLI output is suppressed from job errors to protect session credentials.
- **Narration & render constraints:** Narration must last **3–90 seconds** (`ffprobe` enforced). Output is fixed at **720×1280 (9:16), 30 fps, H.264 + AAC 48 kHz stereo**, discards original video audio, and optionally burns in timed subtitles with a downloadable SRT file.
- **Release timing** — Daily YouTube approvals reserve a future public release. One-off productions submit immediately after approval.
- **YouTube quota** defaults to 100 upload calls per day. Check your project limits in Google Cloud. [YouTube quota guide](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits)
- **Meta / Instagram requirements:** Instagram requires a **Professional (Business/Creator)** account linked to a Facebook Page, Meta App Review / Live mode permissions for public publishing, and a valid long-lived Page Access Token. Upload targets are verified against `https://rupload.facebook.com`, and Instagram container polling times out after ~5 minutes (60 × 5s).
- **Local-only runtime:** The worker binds strictly to `127.0.0.1` and enforces same-origin checks. GitHub Pages hosts only the static UI (Production Desk shows offline there, while the browser-only tools continue working locally).

---

## Testing & Verification

Run the automated worker integration test suite offline (zero credentials read, zero paid provider calls):

```bash
npm test
```

`worker/studio.test.mjs` runs against isolated temporary directories, blocks all unmocked outbound HTTP requests, mocks Gemini / ElevenLabs / YouTube / Meta responses, executes a real `ffmpeg` + `ffprobe` render, and verifies:

- End-to-end `google` and `import` production pipelines with real 9:16 H.264/AAC MP4 output
- Human review gating, copy length validation, target account readiness, and concurrent double-approve protection
- Partial delivery failure, receipt preservation, non-duplicating retries, asset-reusing `/resume`, and worker restart recovery
- Local `Host` / same-origin CSRF / `Range` / path-traversal security guards
- Local account persistence (`.studio/accounts.json`), YouTube OAuth PKCE flow, and optional Google CLI tool gating
- Provider edge cases (Gemini thought filtering, narration 3–90s bounds, Meta `rupload.facebook.com` origin guard, Instagram polling & error states)

Additional scripts:

```bash
npm run build   # Type-check (tsc -b) and build dist/
npm run lint    # Run oxlint
npm run preview # Serve dist/ via Vite preview (static only, no worker API)
```

---

## Security & Local Data

- **Loopback & CSRF protection:** `worker/server.mjs` listens on `127.0.0.1`, validates `Host` is `127.0.0.1` or `localhost`, and requires matching `Origin` plus `x-studio-action: 1` on all non-`GET` requests.
- **Credentials stay local:** `.env` and `.studio/` are gitignored. Credentials saved via the UI are stored in `.studio/accounts.json` (`0600`) and are never returned to the browser.
- **Job artifacts:** Each job writes `job.json` (`0600`), `source.mp4`, `voice.mp3`, and `final.mp4` inside `.studio/<job-id>/`. Delete old folders manually when you want to reclaim disk space.

---

## Built-In Browser Workspace Tools

Alongside the **Production desk** (`/#/production`), the sidebar still includes the standalone client-side workspace tools (`Overview`, `Channels`, `Video Library`, `Clip Studio`, `Captions & Templates`, `Content Calendar`, and `Settings`) that run purely in the browser (and on GitHub Pages) for manual in-browser clipping, SRT/VTT caption editing, and local workspace tracking. Historical architecture research notes for those browser tools live in [docs/RESEARCH.md](./docs/RESEARCH.md).

---

## License

MIT — see [LICENSE](./LICENSE).
