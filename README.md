# ChannelAI · Open-source YouTube Shorts automation

Turn one channel brief into a daily queue of narrated vertical videos. Review each cut, edit its title and description, then approve a time for YouTube to release it. ChannelAI runs on your computer with React, Node.js and FFmpeg.

**[Try the YouTube title and description checker](https://tatheer583.github.io/channel-automation-ai/#demo)** · [Setup guide](docs/SETUP.md) · [MIT license](LICENSE)

## What happens before you approve

1. **Write a fresh script.** Gemini uses your niche, audience, language and recent titles. The worker checks each new daily script against up to 14 recent daily scripts before requesting video or narration.
2. **Catch repeats early.** Exact matches trigger a rewrite. For scripts of at least ten words, the check also catches shared adjacent word pairs covering 80% or more of the longer script’s pairs. A second match stops production. Resume when you want another attempt. This comparison runs locally and can miss paraphrases.
3. **Edit to the voice.** ElevenLabs supplies narration and word timing. Local motion videos show a live audio waveform and highlight the spoken word. For captioned Gemini videos, ChannelAI sends phrase-level scene cues and adjusts playback speed to fit the narration. Review the scene timing before approval, since generated footage can vary. FFmpeg produces a 720 × 1280 MP4 and a separate SRT file.
4. **Review search wording.** Edit the suggested viewer phrase. Check the title and first 150 characters of the description as you type. This is a writing aid. The preview length is a design choice and search positions depend on many factors. [YouTube description guidance](https://support.google.com/youtube/answer/12948449)
5. **Approve the release.** Daily Shorts upload privately with a future YouTube release time. The worker reserves one slot per day with at least 15 minutes of lead time. Check the receipt and manage scheduled uploads in YouTube Studio.

For example, a channel about spring travel in northern Pakistan could use **Hunza Valley packing list** as its search phrase. A title like *Hunza Valley packing list for spring* and an opening like *This Hunza Valley packing list covers cold mornings, sunny walks and a sudden shower* tell viewers what they will learn.

## How ChannelAI compares

| Project | Documented workflow | When to choose it |
| --- | --- | --- |
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo/blob/main/README-en.md) | Generates a script, finds footage and combines subtitles and music into a video | You want a topic-to-video production tool with stock footage |
| [Short Video Maker](https://github.com/gyoridavid/short-video-maker) | Creates short videos through REST and MCP. The repository is archived | You want to study an API-driven video generator |
| [OpenShorts workflow for n8n](https://n8n.io/workflows/18584-clip-youtube-videos-into-shorts-with-openshorts-and-telegram-approval/) | Finds existing YouTube uploads, extracts clips and collects approval through Telegram | You want to repurpose an existing video catalog |
| **ChannelAI** | Starts from a recurring brief, checks for repeated narration before rendering and lets the owner review search wording beside the final cut | You want original daily drafts with a local review queue and timed YouTube releases |

## Quick start

Install **Node.js 24+** and **FFmpeg with FFprobe**. Verify that both media tools are on your PATH.

```sh
git clone https://github.com/tatheer583/channel-automation-ai.git
cd channel-automation-ai
npm ci
npm run build
```

Configure [Firebase owner sign-in](docs/SETUP.md#personal-sign-in) in the local `.studio/firebase.json` file. Run `npm start` and open [the private production desk](http://127.0.0.1:4180/). The public GitHub Pages site offers a browser-only checker. The private desk requires the local worker.

Under **Connections**, add Gemini and ElevenLabs credentials and connect YouTube. Enter a brief, choose a local release time and select **Start daily drafts**. The first draft starts immediately. Keep the worker running on an awake computer to create subsequent drafts. YouTube handles accepted releases independently. [Windows startup and scheduling](docs/SETUP.md#daily-youtube-schedule)

For individual videos, choose Gemini footage, import an MP4, or use the optional Flow and NotebookLM clients. One-off approvals request immediate publishing to the selected YouTube, Instagram Reels and Facebook Reels accounts.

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

## Privacy and provider costs

- Firebase authenticates the studio owner. Local job files and account configuration live in `.studio/`. Protect this folder and `.env` with your operating system account. Both paths are ignored by Git.
- The worker sends prompts to Gemini, narration text to ElevenLabs and approved media to the selected platforms. A repeat can use one additional Gemini text request. API limits, pricing and commercial rights depend on your accounts. [Gemini billing](https://ai.google.dev/gemini-api/docs/billing) · [ElevenLabs publishing terms](https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform)
- Review upload receipts before retrying an interrupted submission. Confirmed destinations are skipped on retry.

## Development

Run `npm test` for isolated worker tests using real FFmpeg and simulated provider responses. Run `npm run build` for type checking and packaging, and `npm run lint` for lint checks. Use `npm start` to test the full private workflow.

To report a problem, [open an issue](https://github.com/tatheer583/channel-automation-ai/issues) with reproduction steps, OS, Node and FFmpeg versions. Remove keys, account details and unpublished content from logs and screenshots.
