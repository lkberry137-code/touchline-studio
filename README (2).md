# Touchline Studio — Football Manager Podcast Maker

Turn your Football Manager saves into realistic, two-host British football podcasts (pre-seeded with **The Gaslight Weekly — Bristol Rovers**).

## Features
- **Multi-Show Studio:** Create separate podcasts for your mates' saves with custom club colours, lore, and rolling **Season Memory**.
- **FM Save Export Parser:** Drag-and-drop Football Manager `Ctrl+P` → *Web Page (`.html`)* exports (League Table, Squad Stats, Fixtures) + quick manager notes.
- **Grounded Script Generation:** Drafts 5-chapter British football podcast scripts using Gemini (`gemini-2.5-flash`) with strict no-hallucination guardrails.
- **Gemini 3.1 Multi-Speaker TTS:** Renders an entire chapter of two-host dialogue in a single API call (`5 calls` per episode), with distinct Gemini voices and UK accent presets (Neutral British, Subtle Bristol/West Country, Northern, Scottish, London, Merseyside, Geordie).
- **Broadcast Mastering & Player:** Loudness-normalized (`-16 LUFS`) MP3s via `ffmpeg`, interactive web player with chapter jumps & synced transcript, MP3 download, and per-show **Podcast RSS 2.0** feeds.
- **Shared Key + BYOK:** Uses the server's `GEMINI_API_KEY` by default for easy sharing with mates, with a built-in browser **Bring Your Own Key** option (`X-Gemini-Api-Key`).

## Local Setup
```bash
npm install
cp .env.example .env
# Add your GEMINI_API_KEY to .env
npm run studio
```
Open `http://localhost:4173`.

## Hosting Online (Railway / Render / Fly.io)
Because episode mastering uses `ffmpeg` and background synthesis, deploy using the included `Dockerfile`:
1. Create a new project on **Railway** or **Render** and connect this GitHub repository.
2. Add environment variable:
   - `GEMINI_API_KEY` = your Google AI Studio key
   - `GEMINI_TTS_MODEL` = `gemini-3.1-flash-tts-preview` *(optional)*
3. Mount a persistent volume at `/app/webapp/data` (so your SQLite database and rendered episodes persist across deploys).
4. Deploy — you'll get a public URL to share straight with your mates!
