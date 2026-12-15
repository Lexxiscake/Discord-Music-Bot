# 🎧 AIKO — Documentación completa

> Referencia técnica y funcional del bot **Aiko**.  
> English version: [AIKO.en.md](./AIKO.en.md) · Guía rápida: [README.es.md](./README.es.md)

**Versión del documento:** 1.0 · **Estado:** funcional en producción.

---

## Índice

1. [Qué es Aiko](#1-qué-es-aiko)
2. [Arquitectura](#2-arquitectura)
3. [Comandos](#3-comandos)
4. [Música](#4-música)
5. [Social](#5-social)
6. [Juegos y decisiones](#6-juegos-y-decisiones)
7. [Vídeo: `/clip` y la Activity](#7-vídeo-clip-y-la-activity)
8. [Ayuda, panel y clips](#8-ayuda-panel-y-clips)
9. [Persistencia](#9-persistencia)
10. [Variables de entorno](#10-variables-de-entorno)
11. [Arranque y operación](#11-arranque-y-operación)
12. [Estructura del proyecto](#12-estructura-del-proyecto)
13. [Límites y números clave](#13-límites-y-números-clave)
14. [Solución de problemas](#14-solución-de-problemas)
15. [Cómo extender Aiko](#15-cómo-extender-aiko)
16. [Glosario y licencia](#16-glosario-y-licencia)

---

## 1. Qué es Aiko

Aiko es un bot de Discord autoalojado, escrito en TypeScript, que combina:

- **Música** gestionada por Lavalink, con cola por servidor y controles interactivos.
- **Social con memoria**: interacciones, ships, confesiones y cumpleaños.
- **Minijuegos** de Decisiones rápidas.
- **Vídeo compartido** dentro de Discord mediante una Embedded App sincronizada.

### Identidad

- **Nombre:** Aiko.
- **Tono:** cercano, divertido y apto para todos los públicos.
- **Idioma:** español en la interfaz y en los mensajes.
- **Público:** servidores pequeños y medianos que quieren música estable y un punto social sin depender de bots públicos saturados.

### Filosofía de diseño

1. **La música nunca se cae por extras.** La Activity, los GIFs y los juegos fallan de forma aislada.
2. **El servidor manda.** Posición, pausa y cola del vídeo viven en el backend, no en cada cliente.
3. **Nada de contenido pirata.** Solo YouTube, Spotify, SoundCloud y URLs directas que el usuario aporte.
4. **Mensajes claros.** Si algo falla, Aiko explica qué pasó y qué puede hacer el usuario.

---

## 2. Arquitectura

### Vista de alto nivel

```
Discord Gateway
  │
  ▼
src/index.ts ──► src/music/*    (Lavalink, cola, panel, clips)
  │           ├─► src/social/*   (interacciones, juegos, cumpleaños, JSON)
  │           ├─► src/help/*     (ayuda interactiva)
  │           └─► src/activity/server.ts
  │                     │
  │                     ├─ Express + WebSocket en 127.0.0.1:3000
  │                     ├─ sirve activity-client compilado desde /public
  │                     └─ yt-dlp + ffmpeg para YouTube
  │
  └── Lavalink 4 en 127.0.0.1:2333
```

### Procesos y puertos

| Proceso | Puerto | Notas |
|---------|--------|-------|
| Bot + Activity | `3000` | Solo loopback (`127.0.0.1`). El túnel lo publica. |
| Lavalink | `2333` | Audio y metadatos. |
| Tailscale Funnel | `443` | URL HTTPS fija para la Activity. |

La Activity corre **dentro del mismo proceso** que el bot. Si su servidor falla, la música sigue funcionando.

### Decisiones clave

- **Sin base de datos externa:** un único `data/social.json` para el estado social.
- **Sin framework web en el bot:** Express solo para la Activity.

---

## 3. Comandos

### Música (11)

| Comando | Qué hace |
|---------|----------|
| `/ping` | Comprueba que el bot responde. |
| `/play <query>` | Reproduce una canción, playlist o URL. |
| `/skip` | Salta la canción actual. |
| `/stop` | Detiene la música y limpia la cola. |
| `/queue` | Muestra la cola. |
| `/nowplaying` | Canción actual con barra de progreso. |
| `/pause` | Pausa. |
| `/resume` | Reanuda. |
| `/seek <posición>` | Salta a un momento (`1:30` o `90`). |
| `/shuffle` | Activa o desactiva el modo aleatorio. |
| `/loopplaylist` | Activa o desactiva el loop infinito. |

### Social (13)

`/interact`, `/accion`, `/ship`, `/8ball`, `/choose`, `/coinflip`, `/roll`, `/dados`, `/wouldyourather`, `/truthordare`, `/confesion`, `/cumple`, `/abrazos`.

### Utilidades (3)

| Comando | Qué hace |
|---------|----------|
| `/ayuda` | Ayuda interactiva con menús y botones. |
| `/panel` | Panel de música con botones. |
| `/clip` | Extrae un fragmento de una pista. |

**Total: 27 comandos** más el **Entry Point** de la Activity, que Discord gestiona aparte y que el despliegue global conserva.

---

## 4. Música

### Flujo de `/play`

1. Se valida que el usuario esté en un canal de voz.
2. Se resuelve la consulta:
   - URL de YouTube → búsqueda directa.
   - URL de Spotify → metadatos y búsqueda del título en YouTube.
   - Texto → búsqueda en YouTube.
3. Se crea o reutiliza la cola del servidor.
4. Si no hay nada sonando, se conecta al canal y se reproduce.
5. Si ya hay música, se añade a la cola.

### Fuentes y fallback

- **YouTube** es la fuente principal de audio.
- **SoundCloud** actúa como respaldo cuando YouTube no resuelve.
- **Spotify** aporta metadatos; el audio se busca en YouTube/SoundCloud.
- Si una pista falla, se registra y se intenta la siguiente de la cola.

### Cola

- Una cola por guild, en memoria.
- Operaciones: añadir, saltar, parar, vaciar, shuffle y loop.
- El loop infinito reinserta la playlist al terminar.
- La cola se pierde al reiniciar el bot.

### Controles y panel

`/panel` publica un embed con botones:

- ⏯ Pausar / Reanudar
- ⏭ Saltar
- ⏹ Parar
- 🔀 Shuffle
- 🔁 Loop

El panel se actualiza y solo lo pueden usar quienes estén en el canal de voz.

### Auto-pausa y auto-desconexión

- Si el canal se queda sin humanos, Aiko pausa y programa una desconexión.
- Si alguien vuelve antes, se cancela y se reanuda.
- Al desconectarse, se limpia el estado de reproducción.

### Preferencias por servidor

- Shuffle y loop se guardan en memoria por guild.
- Se aplican a las siguientes canciones y playlists.

---

## 5. Social

**Archivos:** `src/social/content.ts`, `definitions.ts`, `commands.ts`, `components.ts`, `views.ts`, `store.ts`, `gifs.ts`, `ship.ts`, `dice.ts`, `state.ts`, `birthdays.ts`.

### Las 25 interacciones

`/interact accion:<clave> [usuario:@persona]`

| Clave | Acción | ¿Sin objetivo? |
|-------|--------|----------------|
| `hug` | Abrazar | No |
| `pat` | Acariciar | No |
| `cuddle` | Mimo | No |
| `kiss` | Beso | No |
| `blowkiss` | Beso volado | No |
| `slap` | Bofetada | No |
| `bonk` | Coscorrón | No |
| `kick` | Patada | No |
| `punch` | Puñetazo | No |
| `poke` | Toque | No |
| `tickle` | Cosquillas | No |
| `wave` | Saludar | Sí |
| `highfive` | Choca esos cinco | No |
| `dance` | Bailar | Sí |
| `cry` | Llorar | Sí |
| `laugh` | Reír | Sí |
| `blush` | Sonrojarse | Sí |
| `smile` | Sonreír | Sí |
| `wink` | Guiño | Sí |
| `bite` | Morder | No |
| `handhold` | Tomar de la mano | No |
| `happy` | Feliz | Sí |
| `pout` | Puchero | Sí |
| `shy` | Tímido | Sí |
| `sleep` | Dormir | Sí |

- Las acciones de golpe llevan la aclaración **"de broma"**.
- Si el objetivo es un bot, no se incrementan contadores.

### Contadores

| Contador | Qué mide |
|----------|----------|
| `total` | Usos de esa interacción en el servidor. |
| `pair` | Usos entre esa pareja, en ambos sentidos. |
| `given` | Veces que el autor la ha dado. |
| `received` | Veces que el objetivo la ha recibido. |

La clave de pareja es `idMenor:idMayor:acción`.

### Devolver una interacción

- El embed incluye **"Devolver"** cuando hay objetivo.
- Solo puede pulsarlo quien recibió la interacción.
- Se registra la interacción inversa y se genera otro embed con su propio botón.

### GIFs

Fuentes: **otakugifs**, **PurrBot** y **nekos.life**.

- Se barajan las fuentes compatibles.
- Si una falla, se pasa a la siguiente.
- Se evitan los últimos 8 GIFs de esa reacción.
- Timeout por petición: **3,5 s**.
- Si todo falla, se usa el último válido o se omite la imagen.

### Ships

`/ship usuario1:@A [usuario2:@B]`

- Sin `usuario2`, se usa quien ejecuta el comando.
- Porcentaje pseudoaleatorio por tirada (hash de ids + timestamp).
- Nombre combinado de ambos nombres, máximo 32 caracteres.
- Si son la misma persona: **`AmorPropio`**.
- Botón **"Otra tirada"** solo para quien ejecutó el comando.

### Rankings

`/abrazos [usuario] [accion] [tipo]`

- Con usuario: recibidas, dadas y desglose por interacción.
- Sin usuario: top 10 por dadas o recibidas, con medallas 🥇🥈🥉.

### Confesiones

`/confesion enviar | canal | config`

- `enviar` abre un modal de 1–1000 caracteres.
- Publicación anónima con `allowedMentions: { parse: [] }`.
- `canal` requiere **Gestionar servidor**.
- Sin canal configurado, Aiko pide a un admin que lo configure.

### Cumpleaños

`/cumple set | borrar | canal | lista`

- Valida que la fecha exista.
- Un scheduler revisa cada hora si hay cumpleaños.
- `lastAnnounced` evita repetir el anuncio el mismo día.
- Menciona al cumpleañero con un mensaje aleatorio.

### Cooldowns

- **1,5 s** por usuario en interacciones y juegos.
- `confesion`, `cumple` y `abrazos` no tienen cooldown.
- Los cooldowns viven en memoria.

---

## 6. Juegos y decisiones

| Comando | Descripción |
|---------|-------------|
| `/8ball <pregunta>` | Respuesta aleatoria de la bola mágica. |
| `/choose <opciones>` | Elige una opción separada por comas o líneas. |
| `/coinflip` | Cara o cruz. |
| `/roll` | Dado rápido de 6 caras. |
| `/dados [cantidad] [caras]` | Dados configurables con total. |
| `/wouldyourather` | Dilema aleatorio con botones. |
| `/truthordare [tipo]` | Verdad o reto, con botones para cambiar. |

Los juegos con botones guardan su estado por mensaje y caducan de forma segura.

---

## 7. Vídeo: `/clip` y la Activity

### 7.1 `/clip`

`/clip url:<URL> inicio:<mm:ss> [fin:<mm:ss>] [duracion:<s>] [formato:video|gif]`

- Descarga el fragmento con `yt-dlp` y lo corta con `ffmpeg`.
- Duración: **3–60 s** (GIF: máximo **10 s**).
- Formatos: **MP4 con audio** o **GIF sin audio**.
- Límite de subida: **8 MB**.
- Se envía como archivo adjunto y el temporal se borra.
- Requiere `FFMPEG_PATH` o `ffmpeg` en el PATH.

### 7.2 Activity: visión general

**Archivos:** `src/activity/server.ts`, `auth.ts`, `security.ts`, `youtube.ts`, `specialSongs.ts`; `activity-client/src/main.ts`, `youtube-player.ts`, `discord-patches.ts`.

- Es una **Embedded App** que se abre desde el panel de Actividades del canal de voz.
- El frontend se sirve desde el mismo Express que el bot (puerto `3000`).
- Se comunica por WebSocket en `/ws?session=<token>`.
- El servidor es la fuente de verdad de la posición y de la cola.
- El GIF especial es un estado independiente del vídeo.

### 7.3 Fuentes de vídeo

1. **YouTube** (URL o ID).
2. **Vídeo directo** (URL HTTP/HTTPS a MP4/WebM).

No hay biblioteca local de anime ni rutas del sistema expuestas al cliente.

### 7.4 Modos de YouTube

| Modo | Nombre en la UI | Qué hace |
|------|------------------|----------|
| `stream` | Rápido (sin descarga) | MP4 en RAM si cabe; si no, streaming fragmentado al vuelo. |
| `download` | Calidad (se guarda) | Descarga completa con `yt-dlp`, caché en disco y seek nativo. |
| `iframe` | Iframe (YouTube) | Reproductor oficial embebido mediante URL mappings. |

#### Modo Rápido

1. Se emite el estado `preparing`.
2. Se resuelven las fuentes con `yt-dlp`.
3. Se intenta montar un MP4 en RAM (`/yt-mem`).
4. Si no está listo a tiempo, se usa `/yt-stream` (ffmpeg remuxea al vuelo).
5. Los clientes que entran tarde usan `memSrc` si ya está disponible.

**Límites:** `YT_BUFFER_MAX_MB` 150, `YT_BUFFER_TOTAL_MB` 300, `YT_BUFFER_TTL_MIN` 30, `YT_BUFFER_WAIT_SECONDS` 10.

#### Modo Calidad

- Descarga a `youtube-cache/`.
- Altura máxima `YT_MAX_HEIGHT` (720 por defecto).
- Caché de 12 h y 3000 MB por defecto.
- Se sirve en `/yt/:id` con Range.

#### Modo Iframe

- Usa la IFrame Player API.
- Requiere URL Mappings en el Developer Portal.
- Es el modo más frágil: si falla, usar Rápido o Calidad.

### 7.5 Cola de vídeo

- Por guild, máximo **100 elementos**.
- Operaciones: `queueAdd`, `queueRemove`, `queuePlay`, `queueClear`.
- Cada elemento guarda id, tipo, URL/ID, título y modo.
- Al terminar un vídeo se avanza al siguiente; si no hay cola, se emite `videoStop`.
- La cola se pierde al reiniciar el bot.

### 7.6 Sincronización

- El servidor guarda `positionMs`, `startedAt`, `paused` y `seekSeq`.
- La posición se calcula con el reloj del servidor.
- Se emite el estado cada **5 s** (salvo streaming puro sin `memSrc`).
- Ping a los WebSockets cada **30 s**.
- Los clientes corrigen desviaciones con `playbackRate` o `seek`.

Mensajes del cliente: `videoPlay`, `videoPause`, `videoResume`, `videoSeek`, `videoSkip`, `videoEnded`, `videoStop`, `videoCodecFailed`, `queueAdd`, `queueRemove`, `queuePlay`, `queueClear`.

Mensajes del servidor: `video`, `videoError`, `videoStop`, `queue`, `queueError`, `show`, `hide`.

### 7.7 Códecs y fallback

- Orden preferido: `av01`, `vp09`, `avc1` (configurable con `YT_PREFERRED_CODECS`).
- Se recuerda el último códec que funcionó por guild.
- Un códec fallido se evita durante **30 minutos**.
- Si todos fallan, la UI ofrece **"Abrir en YouTube"**.

### 7.8 GIF especial (la ardilla)

- Regla `ardilla-california` → `/ardilla.gif`.
- Se activa si el título normalizado contiene **`vaguens`** y **`california`**.
- También admite `identifiers` exactos (lista vacía por ahora).
- Con vídeo activo se muestra como aviso pequeño; sin vídeo, a pantalla completa.
- No interrumpe la reproducción.

### 7.9 Endpoints del servidor

| Método | Ruta | Acceso | Para qué |
|--------|------|--------|----------|
| POST | `/api/session` | Público | Canjea el `code` OAuth2 y verifica la instancia. |
| POST | `/api/media-token` | Sesión | Token temporal para medios. |
| GET | `/api/youtube/:videoId` | Sesión | Estado del trabajo de YouTube. |
| GET | `/yt/:videoId` | Token de medios | MP4 descargado (Calidad). |
| GET | `/yt-mem/:videoId` | Token de medios | MP4 en RAM (Rápido). |
| GET | `/yt-stream/:videoId` | Token de medios | Stream fragmentado al vuelo. |
| GET | `/yt-raw/:videoId/:kind` | Interno (`itok`) | Stream crudo para ffmpeg. |
| GET | `/config.json` | Público | `CLIENT_ID` para el frontend. |
| GET | `/healthz` | Público | Liveness (`{"ok":true}`). |
| WS | `/ws?session=...` | Sesión | Estado y control en tiempo real. |
| GET | `/ardilla.gif` | Público | GIF especial. |
| GET | `/` | Público | Frontend compilado. |

### 7.10 Seguridad de la Activity

- **OAuth2 con canje en servidor:** el `code` se cambia usando `DISCORD_CLIENT_SECRET`, que nunca llega al frontend.
- **Verificación de instancia:** se consulta la Activity con el token del bot y se comprueba que el usuario esté dentro.
- **El `guildId` sale de la instancia verificada**, no del cliente.
- **Sesión firmada HMAC-SHA256** (`aiko1_<payload>.<mac>`), con duración configurable.
- **Token de medios aparte**, de vida corta, porque `<video src>` no admite cabeceras.
- **Rate limiting** por socket, sesión, usuario e instancia.
- **Anti-SSRF:** solo `http(s)` público; se bloquean loopback, IPs privadas, `.local`, credenciales en URL y puertos bajos.
- **Solo loopback:** Express escucha en `127.0.0.1`; el túnel publica HTTPS.
- `DISCORD_TOKEN`, `DISCORD_CLIENT_SECRET` y `ACTIVITY_SESSION_SECRET` son secretos. `CLIENT_ID` no.

---

## 8. Ayuda, panel y clips

- **`/ayuda`**: menús por categoría (música, social, juegos, vídeo) con botones y descripciones.
- **`/panel`**: panel de reproducción con botones.
- **`/clip`**: fragmentos de audio/vídeo enviados como archivo.

---

## 9. Persistencia

### En disco

| Ruta | Contenido |
|------|-----------|
| `data/social.json` | Interacciones, contadores, parejas, cumpleaños y canales configurados. |
| `youtube-cache/` | Vídeos descargados y cookies opcionales de YouTube. |

### Solo en memoria

- Colas de música y de vídeo.
- Estado de reproducción y del GIF.
- Cooldowns sociales.
- Preferencias de shuffle/loop.

### Formato de `data/social.json`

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

El archivo se escribe de forma síncrona tras cada cambio relevante. Está ignorado por git.

---

## 10. Variables de entorno

### Discord

| Variable | Descripción |
|----------|-------------|
| `DISCORD_TOKEN` | Token del bot. **Secreto.** |
| `CLIENT_ID` | ID de la aplicación. Público. |
| `GUILD_ID` | Servidor para comandos instantáneos. |
| `DISCORD_CLIENT_SECRET` | Secreto OAuth2 para verificar sesiones de la Activity. |
| `ACTIVITY_SESSION_SECRET` | Clave HMAC de las sesiones. |
| `ACTIVITY_SESSION_TTL_MIN` | Duración de sesión (90 por defecto). |
| `ACTIVITY_MEDIA_TOKEN_TTL_MIN` | Duración del token de medios (20 por defecto). |
| `ACTIVITY_PORT` | Puerto local de la Activity (3000). |

### Lavalink

| Variable | Descripción |
|----------|-------------|
| `LAVALINK_HOST` | Host (por defecto `localhost`). |
| `LAVALINK_PORT` | Puerto (por defecto `2333`). |
| `LAVALINK_PASSWORD` | Contraseña configurada en Lavalink. |

### YouTube y vídeo

| Variable | Descripción |
|----------|-------------|
| `YTDLP_PATH` | Ruta a `yt-dlp`. |
| `FFMPEG_PATH` | Ruta a `ffmpeg`. |
| `YT_MAX_HEIGHT` | Altura máxima (720). |
| `YT_CACHE_DIR` | Carpeta de caché. |
| `YT_CACHE_TTL_H` | Horas de caché (12). |
| `YT_CACHE_MAX_MB` | Tamaño máximo de caché (3000). |
| `YT_BUFFER_MAX_MB` | Tamaño máximo por vídeo en RAM (150). |
| `YT_BUFFER_TOTAL_MB` | RAM total del buffer (300). |
| `YT_BUFFER_TTL_MIN` | Minutos en RAM (30). |
| `YT_BUFFER_WAIT_SECONDS` | Espera máxima montando el MP4 (10). |

### Spotify

| Variable | Descripción |
|----------|-------------|
| `SPOTIFY_CLIENT_ID` | Client ID de Spotify. |
| `SPOTIFY_CLIENT_SECRET` | Client secret de Spotify. |
| `SPOTIFY_REFRESH_TOKEN` | Generado por `npm run spotify-auth`. |
| `SPOTIFY_REDIRECT_URI` | Callback de OAuth (por defecto `http://127.0.0.1:8888/callback`). |

### Cliente de la Activity

| Variable | Descripción |
|----------|-------------|
| `VITE_CLIENT_ID` | Client ID en tiempo de build. Si falta, se lee `/config.json`. |

---

## 11. Arranque y operación

### Requisitos

- Node.js 22+ y npm.
- Java 17+.
- Lavalink 4 (`Lavalink.jar`).
- `yt-dlp` y `ffmpeg`.
- Tailscale (recomendado) para la URL pública.

### Arranque rápido en Windows

```bat
iniciar-bot.bat
```

El lanzador:

1. Comprueba Node, npm, Java y `Lavalink.jar`.
2. Compila la Activity y el servidor.
3. Reinicia Lavalink si hace falta.
4. Activa Tailscale Funnel hacia el puerto `3000`.
5. Arranca el bot en segundo plano.
6. Comprueba `/healthz` en la URL pública.

Opciones: `-NoBuild`, `-NoTunnel`, `-Foreground`, `-Stop` (`detener-bot.bat`).

### Arranque manual

```bash
npm run activity:build
npm run build
npm run deploy
java -jar "%USERPROFILE%\lavalink-server\Lavalink.jar"
npm start
```

### Despliegue de comandos

- `npm run deploy` → comandos de guild (instantáneos).
- `npm run deploy:global` → comandos globales (hasta 1 hora).
- El despliegue global conserva el comando **Entry Point** de la Activity.

### Configurar la Activity

1. Developer Portal → Activities → activar.
2. URL mapping `/` → URL pública HTTPS.
3. Si usas Iframe, añadir los mappings de YouTube (`youtube`, `youtube-nocookie`, `gstatic`, `ytimg`, `yt3`, `google`, `googlevideo`, `googlevideo-www`).
4. Abrir la Activity desde un canal de voz.

---

## 12. Estructura del proyecto

```
src/
  index.ts              Entrada y router de interacciones
  deploy-commands.ts    Registro de comandos
  activity/             Express, WebSocket, auth, seguridad, YouTube, GIF
  commands/             Comandos sueltos
  help/                 Ayuda interactiva
  lavalink/             Cliente Shoukaku
  music/                Cola, reproductor, panel, clips, Spotify
  social/               Interacciones, juegos, cumpleaños, almacenamiento
activity-client/
  index.html            Shell de la Activity
  src/main.ts           Reproductor, cola, WebSocket y sesión
  src/youtube-player.ts IFrame Player API
  src/discord-patches.ts URL mappings de Discord
scripts/
  iniciar-bot.ps1       Lanzador de Windows
```

---

## 13. Límites y números clave

| Límite | Valor |
|--------|-------|
| Comandos slash | 27 + Entry Point |
| Interacciones sociales | 25 |
| Cola de vídeo | 100 elementos por guild |
| Buffer por vídeo | 150 MB |
| Buffer total | 300 MB |
| Caché de YouTube | 3000 MB / 12 h |
| Duración de clip | 3–60 s (GIF ≤ 10 s) |
| Subida de clip | 8 MB |
| Sesión de Activity | 90 min |
| Token de medios | 20 min |
| Rate limit HTTP | 120 req/min por sesión |
| Rate limit WS | 30 mensajes / 10 s |

---

## 14. Solución de problemas

| Síntoma | Causa probable | Solución |
|---------|----------------|----------|
| El bot no responde | Token o comandos sin desplegar | Revisa `DISCORD_TOKEN` y ejecuta `npm run deploy`. |
| Lavalink no conecta | Java o puerto ocupado | Comprueba `2333` y `LAVALINK_PASSWORD`. |
| YouTube da 403 | `yt-dlp` desactualizado o falta de cookies | Actualiza `yt-dlp`; añade `youtube-cache/cookies.txt`. |
| La Activity no abre | Túnel caído o mapping mal | Revisa `/healthz` y el URL mapping `/`. |
| El vídeo se ve negro | Códec no soportado | Prueba Calidad o "Abrir en YouTube". |
| El GIF no aparece | Título sin las palabras clave | La regla busca `vaguens` + `california`. |
| La música se corta al reiniciar | Estado en memoria | Es esperado; la cola no se persiste. |
| Comandos duplicados | Guild + global a la vez | Usa un solo ámbito. |

---

## 15. Cómo extender Aiko

- **Nueva interacción social:** añade la clave en `social/content.ts` y su definición en `definitions.ts`.
- **Nuevo comando de música:** crea el comando en `deploy-commands.ts` y su caso en `src/index.ts`.
- **Nuevo juego:** añade el comando social y su vista/estado en `src/social/`.
- **Nueva canción especial:** añade una regla en `src/activity/specialSongs.ts`.
- **Nuevo endpoint de la Activity:** regístralo en `src/activity/server.ts` con `requireSession` o `requireMedia` según corresponda.
- **Cambiar la UI:** edita `activity-client/src/main.ts`, `style.css` e `index.html`; luego `npm run activity:build`.

Mantén el estado del servidor como fuente de verdad y no expongas rutas del sistema al cliente.

---

## 16. Glosario y licencia

| Término | Significado |
|---------|-------------|
| **Lavalink** | Servidor de audio independiente que reproduce y mezcla. |
| **Shoukaku** | Cliente de Lavalink para Node. |
| **Activity / Embedded App** | App web que Discord abre dentro del cliente. |
| **Entry Point** | Comando especial que lanza la Activity. |
| **URL mapping** | Proxy de Discord que reescribe peticiones externas. |
| **Guild** | Servidor de Discord. |

**Licencia:** ISC. Ver [LICENSE](./LICENSE). El contenido de terceros pertenece a sus respectivos dueños. Aiko no aloja ni distribuye medios con derechos de autor.

---

*Documento mantenido junto al código. Si cambias comportamiento, actualiza AIKO.md y AIKO.en.md.*
