# 🎧 AIKO — Complete documentation

> Technical and functional reference for the **Aiko** bot.  
> Spanish version: [AIKO.md](./AIKO.md) · Quick start: [README.md](./README.md)

**Document version:** 1.0 · **Status:** running in production.

---

## Contents

1. [What Aiko is](#1-what-aiko-is)
2. [Architecture](#2-architecture)
3. [Commands](#3-commands)
4. [Music](#4-music)
5. [Social](#5-social)
6. [Games and decisions](#6-games-and-decisions)
7. [Video: `/clip` and the Activity](#7-video-clip-and-the-activity)
8. [Help, panel and clips](#8-help-panel-and-clips)
9. [Persistence](#9-persistence)
10. [Environment variables](#10-environment-variables)
11. [Running and operations](#11-running-and-operations)
12. [Project structure](#12-project-structure)
13. [Limits and key numbers](#13-limits-and-key-numbers)
14. [Troubleshooting](#14-troubleshooting)
15. [Extending Aiko](#15-extending-aiko)
16. [Glossary and license](#16-glossary-and-license)

---

## 1. What Aiko is

Aiko is a self-hosted Discord bot written in TypeScript that combines:

- **Music** managed by Lavalink, with per-guild queues and interactive controls.
- **Social with memory**: interactions, ships, confessions and birthdays.
- **Mini-games** for quick decisions.
- **Shared video** inside Discord through a synchronized Embedded App.

### Identity

- **Name:** Aiko.
- **Tone:** friendly, playful and suitable for all audiences.
- **Language:** Spanish in the interface and all messages.
- **Audience:** small and medium servers that want stable music and a social touch without relying on saturated public bots.

### Design philosophy

1. **Music never dies because of extras.** The Activity, GIFs and games fail in isolation.
2. **The server is authoritative.** Video position, pause state and queue live in the backend, not in each client.
3. **No pirated content.** Only YouTube, Spotify, SoundCloud and direct URLs provided by the user.
4. **Clear messages.** When something fails, Aiko explains what happened and what the user can do.

---

## 2. Architecture

### High-level view

```
Discord Gateway
  │
  ▼
src/index.ts ──► src/music/*    (Lavalink, queue, panel, clips)
  │           ├─► src/social/*   (interactions, games, birthdays, JSON)
  │           ├─► src/help/*     (interactive help)
  │           └─► src/activity/server.ts
  │                     │
  │                     ├─ Express + WebSocket on 127.0.0.1:3000
  │                     ├─ serves the compiled activity-client from /public
  │                     └─ yt-dlp + ffmpeg for YouTube
  │
  └── Lavalink 4 on 127.0.0.1:2333
```

### Processes and ports

| Process | Port | Notes |
|---------|------|-------|
| Bot + Activity | `3000` | Loopback only (`127.0.0.1`). The tunnel publishes it. |
| Lavalink | `2333` | Audio and metadata. |
| Tailscale Funnel | `443` | Stable HTTPS URL for the Activity. |

The Activity runs **inside the same process** as the bot. If its server fails, music keeps working.

### Key decisions

- **No external database:** a single `data/social.json` holds social state.
- **No web framework in the bot:** Express exists only for the Activity.

---

## 3. Commands

### Music (11)

| Command | What it does |
|---------|--------------|
| `/ping` | Checks that the bot responds. |
| `/play <query>` | Plays a song, playlist or URL. |
| `/skip` | Skips the current song. |
| `/stop` | Stops music and clears the queue. |
| `/queue` | Shows the queue. |
| `/nowplaying` | Current song with a progress bar. |
| `/pause` | Pauses. |
| `/resume` | Resumes. |
| `/seek <position>` | Jumps to a moment (`1:30` or `90`). |
| `/shuffle` | Toggles shuffle mode. |
| `/loopplaylist` | Toggles infinite loop. |

### Social (13)

`/interact`, `/accion`, `/ship`, `/8ball`, `/choose`, `/coinflip`, `/roll`, `/dados`, `/wouldyourather`, `/truthordare`, `/confesion`, `/cumple`, `/abrazos`.

### Utilities (3)

| Command | What it does |
|---------|--------------|
| `/ayuda` | Interactive help with menus and buttons. |
| `/panel` | Music panel with buttons. |
| `/clip` | Extracts a fragment of a track. |

**Total: 27 commands** plus the Activity **Entry Point**, which Discord manages separately and global deployment preserves.

---

## 4. Music

### `/play` flow

1. The user is validated to be in a voice channel.
2. The query is resolved:
   - YouTube URL → direct lookup.
   - Spotify URL → metadata, then title search on YouTube.
   - Text → YouTube search.
3. The guild queue is created or reused.
4. If nothing is playing, the bot joins the channel and starts playback.
5. If music is already playing, the track is appended to the queue.

### Sources and fallback

- **YouTube** is the primary audio source.
- **SoundCloud** acts as a fallback when YouTube cannot resolve.
- **Spotify** provides metadata; audio is searched on YouTube/SoundCloud.
- If a track fails, it is logged and the next queue item is tried.

### Queue

- One queue per guild, in memory.
- Operations: add, skip, stop, clear, shuffle and loop.
- Infinite loop reinserts the playlist when it ends.
- The queue is lost when the bot restarts.

### Controls and panel

`/panel` posts an embed with buttons:

- ⏯ Pause / Resume
- ⏭ Skip
- ⏹ Stop
- 🔀 Shuffle
- 🔁 Loop

The panel updates itself and is restricted to users in the voice channel.

### Auto-pause and auto-disconnect

- If the channel has no humans left, Aiko pauses and schedules a disconnect.
- If someone returns in time, it cancels and resumes.
- On disconnect, playback state is cleared.

### Per-guild preferences

- Shuffle and loop are stored in memory per guild.
- They apply to subsequent songs and playlists.

---

## 5. Social

**Files:** `src/social/content.ts`, `definitions.ts`, `commands.ts`, `components.ts`, `views.ts`, `store.ts`, `gifs.ts`, `ship.ts`, `dice.ts`, `state.ts`, `birthdays.ts`.

### The 25 interactions

`/interact accion:<key> [usuario:@person]`

| Key | Action | Works without target? |
|-----|--------|-----------------------|
| `hug` | Hug | No |
| `pat` | Pat | No |
| `cuddle` | Cuddle | No |
| `kiss` | Kiss | No |
| `blowkiss` | Blow kiss | No |
| `slap` | Slap | No |
| `bonk` | Bonk | No |
| `kick` | Kick | No |
| `punch` | Punch | No |
| `poke` | Poke | No |
| `tickle` | Tickle | No |
| `wave` | Wave | Yes |
| `highfive` | High five | No |
| `dance` | Dance | Yes |
| `cry` | Cry | Yes |
| `laugh` | Laugh | Yes |
| `blush` | Blush | Yes |
| `smile` | Smile | Yes |
| `wink` | Wink | Yes |
| `bite` | Bite | No |
| `handhold` | Hold hands | No |
| `happy` | Happy | Yes |
| `pout` | Pout | Yes |
| `shy` | Shy | Yes |
| `sleep` | Sleep | Yes |

- Hitting actions include the **"de broma"** (just kidding) clarification.
- If the target is a bot, counters are not incremented.

### Counters

| Counter | What it measures |
|---------|------------------|
| `total` | Uses of that interaction across the server. |
| `pair` | Uses between that pair, in both directions. |
| `given` | Times the author has given it. |
| `received` | Times the target has received it. |

The pair key is `smallerId:largerId:action`.

### Returning an interaction

- The embed includes **"Devolver"** (return) when there is a target.
- Only the person who received the interaction can press it.
- The reverse interaction is recorded and a new embed is generated with its own button.

### GIFs

Sources: **otakugifs**, **PurrBot** and **nekos.life**.

- Compatible sources are shuffled.
- If one fails, the next is tried.
- The last 8 GIFs for that reaction are avoided.
- Per-request timeout: **3.5 s**.
- If everything fails, the last valid GIF is used or the image is omitted.

### Ships

`/ship usuario1:@A [usuario2:@B]`

- Without `usuario2`, the command user is used.
- Per-roll pseudo-random percentage (hash of ids + timestamp).
- Combined name from both names, at most 32 characters.
- If both are the same person: **`AmorPropio`**.
- **"Otra tirada"** (roll again) button is only available to the command author.

### Rankings

`/abrazos [usuario] [accion] [tipo]`

- With a user: received, given and a per-interaction breakdown.
- Without a user: top 10 given or received, with 🥇🥈🥉 medals.

### Confessions

`/confesion enviar | canal | config`

- `enviar` opens a 1–1000 character modal.
- Anonymous post with `allowedMentions: { parse: [] }`.
- `canal` requires **Manage Server**.
- Without a configured channel, Aiko asks an admin to set one.

### Birthdays

`/cumple set | borrar | canal | lista`

- Validates that the date exists.
- A scheduler checks every hour for birthdays.
- `lastAnnounced` avoids repeating the announcement on the same day.
- Mentions the birthday person with a random message.

### Cooldowns

- **1.5 s** per user for interactions and games.
- `confesion`, `cumple` and `abrazos` have no cooldown.
- Cooldowns live in memory.

---

## 6. Games and decisions

| Command | Description |
|---------|-------------|
| `/8ball <question>` | Random magic 8-ball answer. |
| `/choose <options>` | Picks one comma/newline-separated option. |
| `/coinflip` | Heads or tails. |
| `/roll` | Quick six-sided die. |
| `/dados [count] [sides]` | Configurable dice with total. |
| `/wouldyourather` | Random dilemma with buttons. |
| `/truthordare [type]` | Truth or dare, with buttons to reroll. |

Button-based games store their state per message and expire safely.

---

## 7. Video: `/clip` and the Activity

### 7.1 `/clip`

`/clip url:<URL> inicio:<mm:ss> [fin:<mm:ss>] [duracion:<s>] [formato:video|gif]`

- Downloads the fragment with `yt-dlp` and cuts it with `ffmpeg`.
- Duration: **3–60 s** (GIF: max **10 s**).
- Formats: **MP4 with audio** or **GIF without audio**.
- Upload limit: **8 MB**.
- Sent as an attachment; the temporary file is deleted.
- Requires `FFMPEG_PATH` or `ffmpeg` in PATH.

### 7.2 Activity: overview

**Files:** `src/activity/server.ts`, `auth.ts`, `security.ts`, `youtube.ts`, `specialSongs.ts`; `activity-client/src/main.ts`, `youtube-player.ts`, `discord-patches.ts`.

- It is an **Embedded App** opened from the voice channel's Activity panel.
- The frontend is served by the same Express server as the bot (port `3000`).
- It communicates over WebSocket at `/ws?session=<token>`.
- The server is the source of truth for position and queue.
- The special GIF is a state independent from the video.

### 7.3 Video sources

1. **YouTube** (URL or ID).
2. **Direct video** (HTTP/HTTPS URL to MP4/WebM).

There is no local anime library and no system paths exposed to the client.

### 7.4 YouTube modes

| Mode | UI name | What it does |
|------|---------|--------------|
| `stream` | Rápido (sin descarga) | MP4 in RAM when it fits; otherwise on-the-fly fragmented streaming. |
| `download` | Calidad (se guarda) | Full `yt-dlp` download, disk cache and native seek. |
| `iframe` | Iframe (YouTube) | Official embedded player through URL mappings. |

#### Fast mode

1. The `preparing` state is emitted.
2. Sources are resolved with `yt-dlp`.
3. An MP4 is buffered in RAM (`/yt-mem`).
4. If it is not ready in time, `/yt-stream` is used (ffmpeg remuxes on the fly).
5. Late clients use `memSrc` when available.

**Limits:** `YT_BUFFER_MAX_MB` 150, `YT_BUFFER_TOTAL_MB` 300, `YT_BUFFER_TTL_MIN` 30, `YT_BUFFER_WAIT_SECONDS` 10.

#### Quality mode

- Downloads to `youtube-cache/`.
- Maximum height `YT_MAX_HEIGHT` (720 by default).
- 12 h and 3000 MB cache by default.
- Served at `/yt/:id` with Range support.

#### Iframe mode

- Uses the IFrame Player API.
- Requires URL Mappings in the Developer Portal.
- It is the most fragile mode: fall back to Fast or Quality.

### 7.5 Video queue

- Per guild, maximum **100 items**.
- Operations: `queueAdd`, `queueRemove`, `queuePlay`, `queueClear`.
- Each item stores id, type, URL/ID, title and mode.
- When a video ends, the next one starts; if the queue is empty, `videoStop` is emitted.
- The queue is lost when the bot restarts.

### 7.6 Synchronization

- The server stores `positionMs`, `startedAt`, `paused` and `seekSeq`.
- Position is computed with the server clock.
- State is emitted every **5 s** (except pure streaming without `memSrc`).
- WebSockets are pinged every **30 s**.
- Clients correct drift with `playbackRate` or `seek`.

Client messages: `videoPlay`, `videoPause`, `videoResume`, `videoSeek`, `videoSkip`, `videoEnded`, `videoStop`, `videoCodecFailed`, `queueAdd`, `queueRemove`, `queuePlay`, `queueClear`.

Server messages: `video`, `videoError`, `videoStop`, `queue`, `queueError`, `show`, `hide`.

### 7.7 Codecs and fallback

- Preferred order: `av01`, `vp09`, `avc1` (configurable with `YT_PREFERRED_CODECS`).
- The last working codec is remembered per guild.
- A failed codec is avoided for **30 minutes**.
- If all fail, the UI offers **"Abrir en YouTube"**.

### 7.8 Special GIF (the squirrel)

- Rule `ardilla-california` → `/ardilla.gif`.
- Triggered when the normalized title contains **`vaguens`** and **`california`**.
- Exact `identifiers` are also supported (list currently empty).
- With an active video it appears as a small toast; without video, full screen.
- It never interrupts playback.

### 7.9 Server endpoints

| Method | Route | Access | Purpose |
|--------|-------|--------|---------|
| POST | `/api/session` | Public | Exchanges the OAuth2 `code` and verifies the instance. |
| POST | `/api/media-token` | Session | Short-lived media token. |
| GET | `/api/youtube/:videoId` | Session | YouTube job status. |
| GET | `/yt/:videoId` | Media token | Downloaded MP4 (Quality). |
| GET | `/yt-mem/:videoId` | Media token | In-RAM MP4 (Fast). |
| GET | `/yt-stream/:videoId` | Media token | On-the-fly fragmented stream. |
| GET | `/yt-raw/:videoId/:kind` | Internal (`itok`) | Raw stream for ffmpeg. |
| GET | `/config.json` | Public | `CLIENT_ID` for the frontend. |
| GET | `/healthz` | Public | Liveness (`{"ok":true}`). |
| WS | `/ws?session=...` | Session | Real-time state and control. |
| GET | `/ardilla.gif` | Public | Special GIF. |
| GET | `/` | Public | Compiled frontend. |

### 7.10 Activity security

- **OAuth2 exchange on the server:** the `code` is exchanged using `DISCORD_CLIENT_SECRET`, which never reaches the frontend.
- **Instance verification:** the Activity is queried with the bot token and the user is checked to be inside it.
- **`guildId` comes from the verified instance**, not from the client.
- **HMAC-SHA256 signed session** (`aiko1_<payload>.<mac>`), with configurable lifetime.
- **Separate media token**, short-lived, because `<video src>` cannot send headers.
- **Rate limiting** per socket, session, user and instance.
- **Anti-SSRF:** only public `http(s)`; loopback, private IPs, `.local`, credentials in URLs and low ports are blocked.
- **Loopback only:** Express listens on `127.0.0.1`; the tunnel publishes HTTPS.
- `DISCORD_TOKEN`, `DISCORD_CLIENT_SECRET` and `ACTIVITY_SESSION_SECRET` are secrets. `CLIENT_ID` is not.

---

## 8. Help, panel and clips

- **`/ayuda`**: category menus (music, social, games, video) with buttons and descriptions.
- **`/panel`**: playback panel with buttons.
- **`/clip`**: audio/video fragments sent as a file.

---

## 9. Persistence

### On disk

| Path | Contents |
|------|----------|
| `data/social.json` | Interactions, counters, pairs, birthdays and configured channels. |
| `youtube-cache/` | Downloaded videos and optional YouTube cookies. |

### In memory only

- Music and video queues.
- Playback and GIF state.
- Social cooldowns.
- Shuffle/loop preferences.

### `data/social.json` format

```json
{
  "guilds": {
    "<guildId>": {
      "interactions": {},
      "totals": {},
      "pairs": {},
      "birthdays": {},
      "confessionChannelId": "...",
      "birthdayChannelId": "..."
    }
  }
}
```

The file is written synchronously after each relevant change. It is ignored by git.

---

## 10. Environment variables

### Discord

| Variable | Description |
|----------|-------------|
| `DISCORD_TOKEN` | Bot token. **Secret.** |
| `CLIENT_ID` | Application ID. Public. |
| `GUILD_ID` | Guild used for instant command deployment. |
| `DISCORD_CLIENT_SECRET` | OAuth2 secret to verify Activity sessions. |
| `ACTIVITY_SESSION_SECRET` | HMAC key for sessions. |
| `ACTIVITY_SESSION_TTL_MIN` | Session lifetime (90 by default). |
| `ACTIVITY_MEDIA_TOKEN_TTL_MIN` | Media token lifetime (20 by default). |
| `ACTIVITY_PORT` | Local Activity port (3000). |

### Lavalink

| Variable | Description |
|----------|-------------|
| `LAVALINK_HOST` | Host (default `localhost`). |
| `LAVALINK_PORT` | Port (default `2333`). |
| `LAVALINK_PASSWORD` | Password configured in Lavalink. |

### YouTube and video

| Variable | Description |
|----------|-------------|
| `YTDLP_PATH` | Path to `yt-dlp`. |
| `FFMPEG_PATH` | Path to `ffmpeg`. |
| `YT_MAX_HEIGHT` | Maximum height (720). |
| `YT_CACHE_DIR` | Cache directory. |
| `YT_CACHE_TTL_H` | Cache hours (12). |
| `YT_CACHE_MAX_MB` | Maximum cache size (3000). |
| `YT_BUFFER_MAX_MB` | Maximum per-video RAM buffer (150). |
| `YT_BUFFER_TOTAL_MB` | Total buffer RAM (300). |
| `YT_BUFFER_TTL_MIN` | Minutes in RAM (30). |
| `YT_BUFFER_WAIT_SECONDS` | Maximum wait while mounting the MP4 (10). |

### Spotify

| Variable | Description |
|----------|-------------|
| `SPOTIFY_CLIENT_ID` | Spotify client ID. |
| `SPOTIFY_CLIENT_SECRET` | Spotify client secret. |
| `SPOTIFY_REFRESH_TOKEN` | Generated by `npm run spotify-auth`. |
| `SPOTIFY_REDIRECT_URI` | OAuth callback (default `http://127.0.0.1:8888/callback`). |

### Activity client

| Variable | Description |
|----------|-------------|
| `VITE_CLIENT_ID` | Build-time client ID. Falls back to `/config.json`. |

---

## 11. Running and operations

### Requirements

- Node.js 22+ and npm.
- Java 17+.
- Lavalink 4 (`Lavalink.jar`).
- `yt-dlp` and `ffmpeg`.
- Tailscale (recommended) for the public URL.

### Windows quick start

```bat
iniciar-bot.bat
```

The launcher:

1. Checks Node, npm, Java and `Lavalink.jar`.
2. Builds the Activity and the server.
3. Restarts Lavalink if needed.
4. Enables Tailscale Funnel towards port `3000`.
5. Starts the bot in the background.
6. Checks `/healthz` on the public URL.

Options: `-NoBuild`, `-NoTunnel`, `-Foreground`, `-Stop` (`detener-bot.bat`).

### Manual start

```bash
npm run activity:build
npm run build
npm run deploy
java -jar "%USERPROFILE%\lavalink-server\Lavalink.jar"
npm start
```

### Command deployment

- `npm run deploy` → guild commands (instant).
- `npm run deploy:global` → global commands (up to 1 hour).
- Global deployment preserves the Activity **Entry Point** command.

### Activity configuration

1. Developer Portal → Activities → enable.
2. URL mapping `/` → public HTTPS URL.
3. If using Iframe mode, add the YouTube mappings (`youtube`, `youtube-nocookie`, `gstatic`, `ytimg`, `yt3`, `google`, `googlevideo`, `googlevideo-www`).
4. Open the Activity from a voice channel.

---

## 12. Project structure

```
src/
  index.ts              Entry point and interaction router
  deploy-commands.ts    Command registration
  activity/             Express, WebSocket, auth, security, YouTube, GIF
  commands/             Standalone commands
  help/                 Interactive help
  lavalink/             Shoukaku client
  music/                Queue, player, panel, clips, Spotify
  social/               Interactions, games, birthdays, storage
activity-client/
  index.html            Activity shell
  src/main.ts           Player, queue, WebSocket and session
  src/youtube-player.ts IFrame Player API
  src/discord-patches.ts Discord URL mappings
scripts/
  iniciar-bot.ps1       Windows launcher
```

---

## 13. Limits and key numbers

| Limit | Value |
|-------|-------|
| Slash commands | 27 + Entry Point |
| Social interactions | 25 |
| Video queue | 100 items per guild |
| Per-video buffer | 150 MB |
| Total buffer | 300 MB |
| YouTube cache | 3000 MB / 12 h |
| Clip duration | 3–60 s (GIF ≤ 10 s) |
| Clip upload | 8 MB |
| Activity session | 90 min |
| Media token | 20 min |
| HTTP rate limit | 120 req/min per session |
| WS rate limit | 30 messages / 10 s |

---

## 14. Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Bot does not respond | Token or undeployed commands | Check `DISCORD_TOKEN` and run `npm run deploy`. |
| Lavalink does not connect | Java or port in use | Check `2333` and `LAVALINK_PASSWORD`. |
| YouTube returns 403 | Outdated `yt-dlp` or missing cookies | Update `yt-dlp`; add `youtube-cache/cookies.txt`. |
| Activity does not open | Tunnel down or wrong mapping | Check `/healthz` and the `/` URL mapping. |
| Video is black | Unsupported codec | Try Quality mode or "Abrir en YouTube". |
| GIF does not appear | Title missing keywords | The rule looks for `vaguens` + `california`. |
| Music cuts out on restart | State is in memory | Expected; the queue is not persisted. |
| Duplicate commands | Guild + global at once | Use a single scope. |

---

## 15. Extending Aiko

- **New social interaction:** add the key in `social/content.ts` and its definition in `definitions.ts`.
- **New music command:** add it in `deploy-commands.ts` and its case in `src/index.ts`.
- **New game:** add the social command and its view/state in `src/social/`.
- **New special song:** add a rule in `src/activity/specialSongs.ts`.
- **New Activity endpoint:** register it in `src/activity/server.ts` with `requireSession` or `requireMedia` as appropriate.
- **Change the UI:** edit `activity-client/src/main.ts`, `style.css` and `index.html`, then run `npm run activity:build`.

Keep the server state as the source of truth and never expose system paths to the client.

---

## 16. Glossary and license

| Term | Meaning |
|------|---------|
| **Lavalink** | Standalone audio server that plays and mixes. |
| **Shoukaku** | Lavalink client for Node. |
| **Activity / Embedded App** | Web app Discord opens inside its client. |
| **Entry Point** | Special command that launches the Activity. |
| **URL mapping** | Discord proxy that rewrites external requests. |
| **Guild** | Discord server. |

**License:** ISC. See [LICENSE](./LICENSE). Third-party content belongs to its respective owners. Aiko does not host or distribute copyrighted media.

---

*Maintained alongside the code. If behavior changes, update both AIKO.md and AIKO.en.md.*
