# 🎵 Aiko

> Bot de música para Discord con Lavalink, soporte de Spotify, comandos sociales, minijuegos y una **Activity (Embedded App)** sincronizada para ver YouTube juntos — sin biblioteca local de anime y sin piratería.

<p align="left">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-ES2022-3178C6?logo=typescript&logoColor=white" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" />
  <img alt="discord.js" src="https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord.js&logoColor=white" />
  <img alt="Lavalink" src="https://img.shields.io/badge/Lavalink-Shoukaku%20v4-FF6B6B" />
  <img alt="License" src="https://img.shields.io/badge/license-ISC-blue" />
</p>

[English](./README.md) · **Español**

📘 **Documentación completa:** [AIKO.md](./AIKO.md) (Español) · [AIKO.en.md](./AIKO.en.md) (English)

---

## Visión general

Aiko es un bot de Discord autoalojado que hace pocas cosas, pero bien:

- **Música resiliente** con Lavalink: cola por servidor, seek, shuffle, loop y panel interactivo.
- **Soporte de Spotify** (enlaces, playlists y álbumes) sobre la búsqueda de YouTube/SoundCloud.
- **Capa social con memoria**: 25 interacciones, ships, contadores, confesiones y cumpleaños guardados por servidor.
- **Minijuegos**: 8ball, elegir, moneda, dados, qué prefieres y verdad o reto.
- **Vídeo dentro de Discord**: una Activity sincronizada que reproduce YouTube para todos los del canal de voz, con cola y estado compartidos.
- **Una ardilla traviesa**: un GIF especial que aparece con ciertas canciones. Nunca interrumpe la reproducción.

La interfaz y todos los mensajes del bot están en español, con un tono divertido y apto para todos.

---

## Funciones

### Música

- Comandos slash: `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/seek`, `/queue`, `/nowplaying`, `/shuffle`, `/loopplaylist`, `/ping`.
- Cola por servidor con enlaces de YouTube y Spotify, búsqueda por texto y playlists.
- Fallback automático entre fuentes cuando una pista no se puede resolver.
- Auto-pausa y auto-desconexión cuando el canal de voz queda vacío; se reanuda al volver alguien.
- Panel de música interactivo (`/panel`) con botones de play/pausa, saltar, parar, shuffle y loop.
- Clips (`/clip`): extrae un fragmento de una pista y lo envía como archivo.

### Social

- `/interact` (alias `/accion`) con 25 interacciones (abrazar, acariciar, besar, cachetear, bailar…).
- `/ship`, `/8ball`, `/choose`, `/coinflip`, `/roll`, `/dados`, `/wouldyourather`, `/truthordare`.
- `/confesion` con envíos anónimos y canal configurable.
- `/cumple` para registrar cumpleaños y anunciarlos cada hora.
- Los contadores se guardan en `data/social.json`, así que sobreviven a los reinicios.

### Vídeo (Activity de Discord)

- Se abre desde el panel de Actividades del canal de voz.
- Todos ven el mismo vídeo a la vez; el servidor es la fuente de verdad de la posición, la pausa y la cola.
- Modos de YouTube:
  - **Rápido (sin descarga)**: MP4 en RAM cuando es posible; si no, streaming fragmentado al vuelo.
  - **Calidad (se guarda)**: descarga completa con `yt-dlp`, caché en disco y seek nativo.
  - **Iframe (YouTube)**: reproductor embebido experimental mediante URL mappings de Discord.
- También admite URLs directas a MP4/WebM.
- Cola compartida con añadir, saltar, quitar y vaciar.
- Botón **"Abrir en YouTube"** cuando un vídeo no se puede decodificar en el cliente actual.
- Sin biblioteca local de anime ni scraping de catálogos con derechos de autor.

---

## Stack técnico

| Capa | Tecnología |
|------|------------|
| Lenguaje | TypeScript (ES2022, CommonJS) |
| Runtime | Node.js 22+ |
| Discord | discord.js v14, `@discordjs/voice` |
| Audio | Lavalink 4 + Shoukaku |
| Vídeo | `yt-dlp`, `ffmpeg`, Express, `ws` |
| Cliente de la Activity | Vite + TypeScript |
| Persistencia | Archivo JSON (`data/social.json`) |
| Extras | Spotify Web API / `spotify-url-info` |

---

## Arquitectura

```
Discord
  │  comandos slash / botones
  ▼
src/index.ts ──────────────► src/music/*      (cola y controles de Lavalink)
  │                          src/social/*     (interacciones, confesiones, cumpleaños)
  │                          src/help/*       (ayuda interactiva)
  │                          src/music/clip.ts
  │
  ├── src/activity/server.ts (Express + WebSocket, 127.0.0.1:3000)
  │      ├── sirve el cliente compilado desde /public
  │      ├── autentica las sesiones de la Activity con Discord
  │      └── resuelve YouTube con yt-dlp/ffmpeg
  │
  └── Lavalink (127.0.0.1:2333) ──► YouTube / SoundCloud / metadatos de Spotify
```

La Activity y el reproductor de música comparten el mismo proceso de Node, pero su estado es independiente: un fallo en la Activity nunca detiene la música.

---

## Comandos (27)

| Grupo | Comandos |
|-------|----------|
| Música (11) | `/ping` `/play` `/skip` `/stop` `/queue` `/nowplaying` `/pause` `/resume` `/seek` `/shuffle` `/loopplaylist` |
| Social (13) | `/interact` `/accion` `/ship` `/8ball` `/choose` `/coinflip` `/roll` `/dados` `/wouldyourather` `/truthordare` `/confesion` `/cumple` `/abrazos` |
| Utilidades (3) | `/ayuda` `/panel` `/clip` |

La Activity usa el comando **Entry Point** de Discord, que se conserva al desplegar los comandos globales.

---

## Requisitos

- **Node.js 22+** y npm
- **Java 17+** (para Lavalink)
- **Lavalink 4** (`Lavalink.jar`) en `%USERPROFILE%\lavalink-server`
- **yt-dlp** y **ffmpeg** en el PATH o configurados por variables de entorno
- Una aplicación de Discord con token de bot
- Para la Activity pública: **Tailscale Funnel** (recomendado) o cualquier túnel HTTPS

---

## Instalación

```bash
git clone https://github.com/Lexxiscake/Discord-Music-Bot.git
cd discord-music-bot
npm install
npm --prefix activity-client install
cp .env.example .env
```

Edita `.env` con tus credenciales (ver la tabla de abajo).

Compila el cliente de la Activity y el servidor:

```bash
npm run activity:build
npm run build
```

Registra los comandos slash:

```bash
npm run deploy          # comandos de guild (instantáneos, requiere GUILD_ID)
npm run deploy:global   # comandos globales (pueden tardar hasta 1 hora)
```

Arranca Lavalink y después el bot:

```bash
java -jar "%USERPROFILE%\lavalink-server\Lavalink.jar"
npm start
```

En Windows puedes usar el lanzador incluido, que comprueba requisitos, compila ambos proyectos, arranca Lavalink, activa el Funnel y ejecuta el bot en segundo plano:

```bat
iniciar-bot.bat            :: compila y arranca
iniciar-bot.bat -NoBuild   :: arranca sin recompilar
iniciar-bot.bat -NoTunnel  :: arranca sin túnel público
iniciar-bot.bat -Foreground
detener-bot.bat            :: detiene bot, Lavalink y túnel
```

Logs: `bot.log` y `bot.log.err`. Están ignorados por git.

---

## Variables de entorno

| Variable | Obligatoria | Descripción |
|----------|-------------|-------------|
| `DISCORD_TOKEN` | sí | Token del bot. Nunca lo subas al repositorio. |
| `CLIENT_ID` | sí | ID de la aplicación. Es público, no un secreto. |
| `GUILD_ID` | recomendada | Servidor usado para desplegar comandos al instante. |
| `DISCORD_CLIENT_SECRET` | Activity | Secreto OAuth2 que usa el servidor para verificar sesiones de la Activity. |
| `ACTIVITY_SESSION_SECRET` | recomendada | Clave HMAC de las sesiones firmadas. Si falta, se genera una aleatoria. |
| `ACTIVITY_PORT` | no | Puerto local de la Activity (por defecto `3000`, solo loopback). |
| `ACTIVITY_SESSION_TTL_MIN` | no | Duración de la sesión en minutos (por defecto `90`). |
| `ACTIVITY_MEDIA_TOKEN_TTL_MIN` | no | Duración del token de medios en minutos (por defecto `20`). |
| `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` | sí | Conexión con Lavalink. |
| `YTDLP_PATH` / `FFMPEG_PATH` | no | Rutas explícitas si no están en el PATH. |
| `YT_MAX_HEIGHT` | no | Altura máxima del vídeo (por defecto `720`). |
| `YT_CACHE_DIR` / `YT_CACHE_TTL_H` / `YT_CACHE_MAX_MB` | no | Caché en disco para el modo Calidad. |
| `YT_BUFFER_MAX_MB` / `YT_BUFFER_TOTAL_MB` / `YT_BUFFER_TTL_MIN` | no | Límites del buffer en RAM para el modo Rápido. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | no | Credenciales oficiales de Spotify Web API. |
| `SPOTIFY_REFRESH_TOKEN` | no | Generado por `npm run spotify-auth` para playlists grandes. |
| `VITE_CLIENT_ID` | no | Client ID en tiempo de build para la Activity (si falta, usa `/config.json`). |

Los archivos `.env` están ignorados por git salvo los ejemplos.

---

## Configurar la Activity en Discord

1. En el **Developer Portal → Activities**, activa las Activities para tu aplicación.
2. Añade el URL mapping de la Activity:
   - Prefijo `/` → tu URL HTTPS pública (por ejemplo, la de Tailscale Funnel).
3. Abre la Activity desde el panel de Actividades de un canal de voz.
4. Si usas el modo **Iframe**, añade también estos mappings:

| Prefijo | Destino |
|---------|---------|
| `youtube` | `www.youtube.com` |
| `youtube-nocookie` | `www.youtube-nocookie.com` |
| `gstatic` | `www.gstatic.com` |
| `ytimg` | `i.ytimg.com` |
| `yt3` | `yt3.ggpht.com` |
| `google` | `www.google.com` |
| `googlevideo` | `*.googlevideo.com` |
| `googlevideo-www` | `www.googlevideo.com` |

El servidor solo escucha en `127.0.0.1`; el túnel lo expone por HTTPS. No expongas el puerto `3000` directamente a Internet.

---

## Estructura del proyecto

```
src/
  index.ts                 Entrada del bot y router de interacciones
  deploy-commands.ts       Registro de comandos slash
  activity/                Servidor de la Embedded App, auth, seguridad, YouTube y GIF
  commands/                Comandos sueltos
  help/                    Ayuda interactiva
  lavalink/                Cliente Shoukaku
  music/                   Cola, reproducción, panel, clips y Spotify
  social/                  Interacciones, juegos, cumpleaños y persistencia
activity-client/
  index.html               Estructura de la Activity
  src/main.ts              Reproductor, cola, WebSocket y sesión
  src/youtube-player.ts    Wrapper del reproductor IFrame
  src/discord-patches.ts   URL mappings de Discord para fetch/XHR
scripts/
  iniciar-bot.ps1          Lanzador de Windows
```

---

## Solución de problemas

| Síntoma | Comprueba |
|---------|-----------|
| El bot no responde | `DISCORD_TOKEN`, despliegue de comandos, bot en línea |
| Lavalink no conecta | Java activo, puerto `2333`, `LAVALINK_PASSWORD` |
| YouTube falla o da 403 | Actualiza `yt-dlp`, añade `youtube-cache/cookies.txt` |
| La Activity no abre | Túnel activo, `/healthz` responde `200`, URL mapping |
| La Activity abre pero el vídeo se ve negro | Prueba el modo Calidad, actualiza `yt-dlp`/`ffmpeg`, revisa el fallback de códec |
| El GIF de la ardilla no aparece | La regla busca `vaguens` + `california` en el título |

Más detalle en [AIKO.md](./AIKO.md).

---

## Licencia

ISC. Ver [LICENSE](./LICENSE).

El contenido de terceros (YouTube, Spotify, proveedores de GIFs) pertenece a sus respectivos dueños. Aiko no aloja ni distribuye medios con derechos de autor.
