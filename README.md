# 🎵 Aiko

> A Discord music bot with Lavalink, Spotify support, social commands, mini-games and a synchronized **Discord Embedded App** for watching YouTube together — no local anime library, no piracy.

<p align="left">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-ES2022-3178C6?logo=typescript&logoColor=white" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" />
  <img alt="discord.js" src="https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white" />
  <img alt="Lavalink" src="https://img.shields.io/badge/Lavalink-Shoukaku%20v4-FF6B6B" />
  <img alt="License" src="https://img.shields.io/badge/license-ISC-blue" />
</p>

**English** · [Español](./README.es.md)

📘 **Full documentation:** [AIKO.en.md](./AIKO.en.md) (English) · [AIKO.md](./AIKO.md) (Español)

---

## Overview

Aiko is a self-hosted Discord bot focused on doing a few things very well:

- **Resilient music playback** through Lavalink, with per-guild queues, seek, shuffle, loop and an interactive control panel.
- **Spotify support** (links, playlists, albums) on top of YouTube/SoundCloud search.
- **Social layer with memory**: 25 interactions, ships, counters, confessions and birthdays stored per guild.
- **Mini-games**: 8ball, choose, coinflip, dice, would-you-rather and truth-or-dare.
- **Video inside Discord**: a synchronized Embedded App that plays YouTube videos for everyone in the voice channel, with a shared queue and playback state.
- **A mischievous squirrel**: a special GIF that appears when certain songs play. It never interrupts playback.

The interface and all bot messages are in Spanish, with a playful tone suitable for all audiences.

---

## Features

### Music

- Slash commands: `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/seek`, `/queue`, `/nowplaying`, `/shuffle`, `/loopplaylist`, `/ping`.
- Queue per guild built from YouTube and Spotify links, plain text search and playlists.
- Automatic fallback between sources when a track cannot be resolved.
- Auto-pause and auto-disconnect when the voice channel becomes empty; resumes when someone comes back.
- Interactive music panel (`/panel`) with buttons for play/pause, skip, stop, shuffle and loop.
- Clips (`/clip`): extracts a fragment of a track and sends it as a file.

### Social

- `/interact` (aliases `/accion`) with 25 interactions (hug, pat, kiss, slap, dance…).
- `/ship`, `/8ball`, `/choose`, `/coinflip`, `/roll`, `/dados`, `/wouldyourather`, `/truthordare`.
- `/confesion` with anonymous submissions and a configurable channel.
- `/cumple` for birthday registration and hourly announcements.
- Counters are stored in `data/social.json`, so they survive restarts.

### Video (Discord Activity)

- Opens from the voice channel's Activity panel.
- Everyone sees the same video at the same time; the server is the source of truth for position, pause state and queue.
- YouTube playback modes:
  - **Rápido (sin descarga)**: MP4 buffered in RAM when possible, otherwise on-the-fly fragmented streaming.
  - **Calidad (se guarda)**: full download with `yt-dlp`, cached on disk, native seek.
  - **Iframe (YouTube)**: experimental embedded player through Discord URL mappings.
- Direct MP4/WebM URLs are also supported.
- Shared queue with add, jump, remove and clear.
- "Open on YouTube" fallback when a video cannot be decoded in the current client.
- No local anime library, no scraping of copyrighted catalogues.

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Language | TypeScript (ES2022, CommonJS) |
| Runtime | Node.js 22+ |
| Discord | discord.js v14, `@discordjs/voice` |
| Audio | Lavalink 4 + Shoukaku |
| Video | `yt-dlp`, `ffmpeg`, Express, `ws` |
| Activity client | Vite + TypeScript |
| Persistence | JSON file (`data/social.json`) |
| Extras | Spotify Web API / `spotify-url-info` |

---

## Architecture

```
Discord
  │  slash commands / buttons
  ▼
src/index.ts ──────────────► src/music/*      (Lavalink queue and controls)
  │                          src/social/*     (interactions, confessions, birthdays)
  │                          src/help/*       (interactive help)
  │                          src/music/clip.ts
  │
  ├── src/activity/server.ts (Express + WebSocket, 127.0.0.1:3000)
  │      ├── serves the compiled client from /public
  │      ├── authenticates Discord Activity sessions
  │      └── resolves YouTube through yt-dlp/ffmpeg
  │
  └── Lavalink (127.0.0.1:2333) ──► YouTube / SoundCloud / Spotify metadata
```

The Activity and the music player share the same Node process, but their state is independent: a failure in the Activity never stops the music.

---

## Commands (27)

| Group | Commands |
|-------|----------|
| Music (11) | `/ping` `/play` `/skip` `/stop` `/queue` `/nowplaying` `/pause` `/resume` `/seek` `/shuffle` `/loopplaylist` |
| Social (13) | `/interact` `/accion` `/ship` `/8ball` `/choose` `/coinflip` `/roll` `/dados` `/wouldyourather` `/truthordare` `/confesion` `/cumple` `/abrazos` |
| Utilities (3) | `/ayuda` `/panel` `/clip` |

The Activity itself uses Discord's **Entry Point** command, which is preserved when commands are deployed globally.

---

## Requirements

- **Node.js 22+** and npm
- **Java 17+** (for Lavalink)
- **Lavalink 4** (`Lavalink.jar`) in `%USERPROFILE%\lavalink-server`
- **yt-dlp** and **ffmpeg** available in PATH or configured through environment variables
- A Discord application with a bot token
- For the public Activity: **Tailscale Funnel** (recommended) or any HTTPS tunnel

---

## Installation

```bash
git clone https://github.com/Lexxiscake/Discord-Music-Bot.git
cd discord-music-bot
npm install
npm --prefix activity-client install
cp .env.example .env
```

Edit `.env` with your credentials (see the table below).

Build the Activity client and the server:

```bash
npm run activity:build
npm run build
```

Register the slash commands:

```bash
npm run deploy          # guild commands (instant, requires GUILD_ID)
npm run deploy:global   # global commands (may take up to 1 hour)
```

Start Lavalink, then the bot:

```bash
java -jar "%USERPROFILE%\lavalink-server\Lavalink.jar"
npm start
```

On Windows you can use the included launcher, which checks requirements, builds both projects, starts Lavalink, enables the Funnel and runs the bot in the background:

```bat
iniciar-bot.bat            :: build + start
iniciar-bot.bat -NoBuild   :: start without rebuilding
iniciar-bot.bat -NoTunnel  :: start without public tunnel
iniciar-bot.bat -Foreground
detener-bot.bat            :: stop bot, Lavalink and tunnel
```

Logs: `bot.log` and `bot.log.err`. These are ignored by git.

---

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DISCORD_TOKEN` | yes | Bot token. Never commit it. |
| `CLIENT_ID` | yes | Application ID. Public, not a secret. |
| `GUILD_ID` | recommended | Guild used for instant command deployment. |
| `DISCORD_CLIENT_SECRET` | Activity | OAuth2 secret used by the server to verify Activity sessions. |
| `ACTIVITY_SESSION_SECRET` | recommended | HMAC key for signed sessions. Random one is generated if missing. |
| `ACTIVITY_PORT` | no | Local Activity server port (default `3000`, loopback only). |
| `ACTIVITY_SESSION_TTL_MIN` | no | Session lifetime in minutes (default `90`). |
| `ACTIVITY_MEDIA_TOKEN_TTL_MIN` | no | Media token lifetime in minutes (default `20`). |
| `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` | yes | Lavalink connection. |
| `YTDLP_PATH` / `FFMPEG_PATH` | no | Explicit binary paths if not in PATH. |
| `YT_MAX_HEIGHT` | no | Maximum video height (default `720`). |
| `YT_CACHE_DIR` / `YT_CACHE_TTL_H` / `YT_CACHE_MAX_MB` | no | Disk cache for Quality mode. |
| `YT_BUFFER_MAX_MB` / `YT_BUFFER_TOTAL_MB` / `YT_BUFFER_TTL_MIN` | no | RAM buffer limits for Fast mode. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | no | Official Spotify Web API credentials. |
| `SPOTIFY_REFRESH_TOKEN` | no | Generated by `npm run spotify-auth` for large playlists. |
| `VITE_CLIENT_ID` | no | Build-time client ID for the Activity (falls back to `/config.json`). |

`.env` files are ignored by git except the examples.

---

## Discord Activity setup

1. In the **Discord Developer Portal → Activities**, enable Activities for your application.
2. Add the Activity URL mapping:
   - Prefix `/` → your public HTTPS URL (e.g. the Tailscale Funnel URL).
3. Open the Activity from a voice channel's Activity panel.
4. If you use the **Iframe** mode, add these URL mappings too:

| Prefix | Target |
|--------|--------|
| `youtube` | `www.youtube.com` |
| `youtube-nocookie` | `www.youtube-nocookie.com` |
| `gstatic` | `www.gstatic.com` |
| `ytimg` | `i.ytimg.com` |
| `yt3` | `yt3.ggpht.com` |
| `google` | `www.google.com` |
| `googlevideo` | `*.googlevideo.com` |
| `googlevideo-www` | `www.googlevideo.com` |

The server only listens on `127.0.0.1`; the tunnel exposes it over HTTPS. Do not expose port `3000` directly to the Internet.

---

## Project structure

```
src/
  index.ts                 Bot entry point and interaction router
  deploy-commands.ts       Slash command registration
  activity/                Embedded App server, auth, security, YouTube, GIF
  commands/                Standalone commands
  help/                    Interactive help
  lavalink/                Shoukaku client
  music/                   Queue, playback, panel, clips, Spotify
  social/                  Interactions, games, birthdays, persistence
activity-client/
  index.html               Activity shell
  src/main.ts              Player, queue, WebSocket, session handling
  src/youtube-player.ts    IFrame player wrapper
  src/discord-patches.ts   Discord URL mappings for fetch/XHR
scripts/
  iniciar-bot.ps1          Windows launcher
```

---

## Troubleshooting

| Symptom | Check |
|---------|-------|
| Bot does not respond | `DISCORD_TOKEN`, command deployment, bot online |
| Lavalink does not connect | Java running, port `2333`, `LAVALINK_PASSWORD` |
| YouTube fails or returns 403 | Update `yt-dlp`, add `youtube-cache/cookies.txt` |
| Activity does not open | Tunnel running, `/healthz` returns `200`, URL mapping |
| Activity opens but video is black | Try Quality mode, update `yt-dlp`/`ffmpeg`, check codec fallback |
| Squirrel GIF does not appear | The rule matches `vaguens` + `california` in the title |

More detail in [AIKO.en.md](./AIKO.en.md).

---

## License

ISC. See [LICENSE](./LICENSE).

Third-party content (YouTube, Spotify, GIF providers) belongs to its respective owners. Aiko does not host or distribute copyrighted media.
