// ─────────────────────────────────────────────
// SERVIDOR DE LA ACTIVIDAD (Embedded App)
// ─────────────────────────────────────────────
// Express sirve el frontend compilado en /public, el GIF y los vídeos
// locales de ANIME_DIR. WebSocket en /ws?guild=ID mantiene el estado por
// servidor: GIF (canción especial) y vídeo (anime) son estados INDEPENDIENTES.
//
// Este servidor vive dentro del mismo proceso que el bot. Un fallo aquí
// NUNCA debe tumbar la reproducción de música: todas las funciones públicas
// capturan sus propios errores.

import express from "express";
import http from "http";
import path from "path";
import { WebSocketServer, WebSocket } from "ws";
import { getEpisode, publicLibrary, scanLibrary } from "./media";
import {
  getBufferedYoutube,
  isValidYoutubeId,
  prepareYoutube,
  resolveStreamSources,
  spawnStreamProcess,
  youtubeFile,
  youtubeStatus,
  type BufferedYoutube,
  type YoutubeJob,
} from "./youtube";

export interface ActivityShowPayload {
  /** Ruta pública del GIF, p. ej. "/ardilla.gif". */
  gif: string;
  /** Título de la canción que se está mostrando. */
  title: string;
}

/** Estado autoritativo del vídeo de un guild. */
type VideoSourceType = "local" | "direct" | "youtube";

interface VideoState {
  sourceType: VideoSourceType;
  animeId: string;
  episodeId: string;
  animeTitle: string;
  episodeTitle: string;
  src: string;
  /** Posición (ms) en el momento de `startedAt` o de la última pausa/seek. */
  positionMs: number;
  paused: boolean;
  /** Epoch ms en que empezó a correr la posición actual. */
  startedAt: number;
  /** YouTube: descargando/mezclando todavía; el cliente muestra progreso. */
  preparing?: boolean;
  /** YouTube: 0–100 de la preparación. */
  progress?: number;
  /** Texto del overlay de preparación ("Descargando…" / "Cargando…"). */
  preparingLabel?: string;
  /** Duración conocida (ms), útil antes de cargar los metadatos del MP4. */
  durationMs?: number;
  /** Enlace externo (YouTube) para el botón "Abrir en YouTube". */
  externalUrl?: string;
  /** YouTube en modo streaming: no hay archivo, cada cliente abre /yt-stream. */
  stream?: boolean;
  /** Sube en cada seek para que los clientes recarguen el stream en la posición. */
  seekSeq?: number;
}

interface ClientMessage {
  type?: string;
  sourceType?: VideoSourceType;
  animeId?: string;
  episodeId?: string;
  positionMs?: number;
  src?: string;
  url?: string;
  title?: string;
  videoId?: string;
  /** YouTube: "stream" (por defecto, sin disco) o "download" (se guarda). */
  playMode?: "stream" | "download";
}

const DEFAULT_PORT = 3000;
/** Base local que usa ffmpeg para leer de /yt-raw (se fija al arrancar). */
let localBaseUrl = `http://127.0.0.1:${DEFAULT_PORT}`;

const clients = new Map<string, Set<WebSocket>>();
const gifStates = new Map<string, ActivityShowPayload>();
const videoStates = new Map<string, VideoState>();
const youtubeSubs = new Map<string, () => void>();

let started = false;
let httpServer: http.Server | null = null;
let socketServer: WebSocketServer | null = null;
let heartbeat: NodeJS.Timeout | null = null;
let videoSync: NodeJS.Timeout | null = null;

// dist/activity/server.js → ../../public ; src/activity/server.ts → ../../public
const PUBLIC_DIR = path.resolve(__dirname, "..", "..", "public");

// ─────────────────────────────────────────────
// INTERNOS
// ─────────────────────────────────────────────

function sendJson(ws: WebSocket, data: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function broadcast(guildId: string, data: unknown): void {
  const sockets = clients.get(guildId);
  if (!sockets || sockets.size === 0) return;

  for (const ws of sockets) {
    sendJson(ws, data);
  }
}

/** Posición actual del vídeo según el reloj del servidor. */
function currentPositionMs(state: VideoState, now = Date.now()): number {
  if (state.paused) return Math.max(0, state.positionMs);
  return Math.max(0, state.positionMs + (now - state.startedAt));
}

/** Mensaje `video` con la posición ya calculada para el cliente. */
function serializeVideo(state: VideoState) {
  const now = Date.now();
  return {
    type: "video" as const,
    sourceType: state.sourceType,
    animeId: state.animeId,
    episodeId: state.episodeId,
    animeTitle: state.animeTitle,
    episodeTitle: state.episodeTitle,
    title: state.episodeTitle,
    src: state.src,
    positionMs: currentPositionMs(state, now),
    paused: state.paused,
    preparing: state.preparing ?? false,
    progress: state.progress ?? 0,
    preparingLabel: state.preparingLabel ?? null,
    durationMs: state.durationMs ?? 0,
    externalUrl: state.externalUrl ?? null,
    stream: state.stream ?? false,
    seekSeq: state.seekSeq ?? 0,
    serverNow: now,
  };
}

function clampPosition(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num);
}

/**
 * Interpreta `Range: bytes=...` para un buffer de `size` bytes.
 * Devuelve `null` si no hay rango, `"invalid"` si es inservible (416) o los
 * límites inclusivos que hay que servir (206).
 */
function parseByteRange(
  header: string,
  size: number
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  if (size <= 0) return "invalid";

  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match) return "invalid";

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";

  // bytes=-N → los últimos N bytes.
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start >= size ||
    end < start
  ) {
    return "invalid";
  }

  return { start, end };
}

// ─────────────────────────────────────────────
// HELPERS DE URL
// ─────────────────────────────────────────────

function extractYoutubeId(raw: string): string | null {
  const input = raw.trim();
  if (!input) return null;

  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;

  try {
    const url = new URL(input.includes("://") ? input : `https://${input}`);
    const host = url.hostname.replace(/^www\./, "").replace(/^m\./, "");

    if (host === "youtu.be") {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return id ? id.split("?")[0] : null;
    }

    if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
      const v = url.searchParams.get("v");
      if (v) return v;

      const parts = url.pathname.split("/").filter(Boolean);
      const idx = parts.findIndex((p) => ["embed", "shorts", "live", "v"].includes(p));
      if (idx >= 0 && parts[idx + 1]) return parts[idx + 1].split("?")[0];
    }
  } catch {
    return null;
  }

  return null;
}

function isDirectVideoUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;

  // Una URL de YouTube no es un MP4/WebM directo: no se manda a `<video src>`.
  if (extractYoutubeId(value)) return false;

  // Ruta ya servida por nuestro Express.
  if (value.startsWith("/media/")) return true;

  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function titleFromUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const last = decodeURIComponent(url.pathname).split("/").filter(Boolean).pop();
    if (!last) return url.hostname;
    return last.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ") || url.hostname;
  } catch {
    return raw.slice(0, 80);
  }
}

// ─────────────────────────────────────────────
// YOUTUBE (lo descarga y mezcla el servidor)
// ─────────────────────────────────────────────

function detachYoutube(guildId: string): void {
  const unsubscribe = youtubeSubs.get(guildId);
  if (!unsubscribe) return;

  youtubeSubs.delete(guildId);
  try {
    unsubscribe();
  } catch {
    /* ignorar */
  }
}

function onYoutubeJob(guildId: string, videoId: string, job: YoutubeJob): void {
  const state = videoStates.get(guildId);
  if (!state || state.sourceType !== "youtube" || state.episodeId !== videoId) return;

  if (job.status === "error") {
    videoStates.delete(guildId);
    detachYoutube(guildId);
    console.warn(`[Activity] YouTube falló en guild ${guildId}: ${job.error}`);
    broadcast(guildId, {
      type: "videoError",
      message: job.error || "No se pudo preparar el vídeo de YouTube.",
    });
    return;
  }

  if (job.status === "ready") {
    state.preparing = false;
    state.progress = 100;
    state.paused = false;
    state.positionMs = 0;
    state.startedAt = Date.now();
    if (job.title) state.episodeTitle = job.title;
    if (job.durationMs) state.durationMs = job.durationMs;

    console.log(
      `[Activity] YouTube listo en guild ${guildId}: ${state.episodeTitle}`
    );
    broadcast(guildId, serializeVideo(state));
    detachYoutube(guildId);
    return;
  }

  // Descargando/mezclando: se avisa como mucho cada 2 % para no saturar el WS.
  const progress = Math.round(job.progress);
  const title = job.title || state.episodeTitle;
  const changed =
    state.preparing !== true ||
    Math.abs((state.progress ?? 0) - progress) >= 2 ||
    state.episodeTitle !== title;

  state.preparing = true;
  state.paused = true;
  state.progress = progress;
  state.episodeTitle = title;

  if (changed) {
    broadcast(guildId, serializeVideo(state));
  }
}

function attachYoutube(guildId: string, videoId: string): void {
  detachYoutube(guildId);

  try {
    const { unsubscribe } = prepareYoutube(videoId, (job) => {
      try {
        onYoutubeJob(guildId, videoId, job);
      } catch (err) {
        console.warn(`[Activity] Error actualizando YouTube (guild ${guildId}):`, err);
      }
    });
    youtubeSubs.set(guildId, unsubscribe);
  } catch (err) {
    videoStates.delete(guildId);
    broadcast(guildId, {
      type: "videoError",
      message: (err as Error).message || "No se pudo preparar YouTube.",
    });
  }
}

// ─────────────────────────────────────────────
// MENSAJES DEL CLIENTE (control del vídeo)
// ─────────────────────────────────────────────

/**
 * Modo Rápido: resuelve las fuentes y, si el vídeo cabe en el límite, lo
 * sirve desde RAM con /yt-mem (MP4 normal, duración y Range conocidos). Si no
 * cabe o el remux falla, cae al streaming fragmentado /yt-stream de siempre.
 */
async function startYoutubeFast(guildId: string, videoId: string): Promise<void> {
  try {
    const sources = await resolveStreamSources(videoId);

    const preparingState = videoStates.get(guildId);
    if (!preparingState || preparingState.episodeId !== videoId) return;

    if (sources.title) preparingState.episodeTitle = sources.title;
    if (sources.durationMs > 0) preparingState.durationMs = sources.durationMs;

    let bufferedVideo: Awaited<ReturnType<typeof getBufferedYoutube>> = null;

    // Debug temporal; NO cambia la lógica de reproducción.
    const bufferStartedAt = Date.now();
    let bufferError: string | null = null;
    let bufferReturnedNull = false;

    try {
      bufferedVideo = await getBufferedYoutube(
        videoId,
        localBaseUrl,
        (percent) => {
          const current = videoStates.get(guildId);
          if (!current || current.episodeId !== videoId || !current.preparing) {
            return;
          }
          current.progress = Math.max(0, Math.min(99, Math.round(percent)));
          broadcast(guildId, serializeVideo(current));
        }
      );
      bufferReturnedNull = bufferedVideo === null;
    } catch (err) {
      bufferError = (err as Error).message || "unknown_buffer_error";
      console.warn(
        `[Activity] Buffer en RAM falló (${videoId}); se usa streaming:`,
        (err as Error).message
      );
    }

    // Debug temporal; una sola línea. NO cambia la ruta ni el resto.
    const bufferMs = Date.now() - bufferStartedAt;
    const route = bufferedVideo ? "mem" : "stream";
    const fallbackReason = bufferedVideo
      ? null
      : bufferError ?? (bufferReturnedNull ? "getBufferedYoutube_returned_null" : "getBufferedYoutube_returned_null");

    console.log(
      "[Activity] startYoutubeFast",
      JSON.stringify({
        at: new Date().toISOString(),
        videoId,
        guildId,
        route,
        fallbackReason,
        bufferMs,
      })
    );

    const current = videoStates.get(guildId);
    if (!current || current.episodeId !== videoId) return;

    if (bufferedVideo) {
      current.src = `/yt-mem/${videoId}`;
      current.stream = false;
      current.preparing = false;
      current.progress = 100;
      current.durationMs = bufferedVideo.durationMs || current.durationMs;
      current.episodeTitle = bufferedVideo.title || current.episodeTitle;
    } else {
      current.src = `/yt-stream/${videoId}?t=0`;
      current.stream = true;
      current.seekSeq = 0;
      current.preparing = false;
      current.progress = undefined;
      current.preparingLabel = undefined;
    }

    // Empieza desde cero cuando el vídeo ya se puede abrir.
    current.positionMs = 0;
    current.startedAt = Date.now();
    broadcast(guildId, serializeVideo(current));

    console.log(
      `[Activity] YouTube listo en guild ${guildId}: ${videoId} ` +
        `(${bufferedVideo ? "memoria" : "streaming"})`
    );
  } catch (err) {
    const current = videoStates.get(guildId);
    if (!current || current.episodeId !== videoId) return;

    videoStates.delete(guildId);
    console.warn(
      `[Activity] Vídeo rápido falló en guild ${guildId}:`,
      (err as Error).message
    );
    broadcast(guildId, {
      type: "videoError",
      message: (err as Error).message || "No se pudo preparar el vídeo de YouTube.",
    });
  }
}

function handleVideoMessage(guildId: string, ws: WebSocket, message: ClientMessage): void {
  const type = message.type;

  if (type === "videoPlay") {
    const sourceType = message.sourceType ?? "local";
    const now = Date.now();

    // ── YouTube: el iframe está bloqueado en Discord, así que el servidor
    //    lo sirve él mismo: en streaming (ffmpeg al vuelo, sin disco) o
    //    descargándolo y mezclándolo como MP4 (/yt/:id). ──
    if (sourceType === "youtube") {
      const raw = String(message.url ?? message.src ?? "").trim();
      const videoId = extractYoutubeId(raw);

      if (!videoId || !isValidYoutubeId(videoId)) {
        sendJson(ws, { type: "videoError", message: "No reconozco una URL/ID de YouTube." });
        return;
      }

      const mode = message.playMode === "download" ? "download" : "stream";

      if (mode === "download") {
        detachYoutube(guildId);

        const state: VideoState = {
          sourceType: "youtube",
          animeId: "video-youtube",
          episodeId: videoId,
          animeTitle: "YouTube",
          episodeTitle: "Preparando vídeo…",
          src: `/yt/${videoId}`,
          positionMs: 0,
          paused: true,
          startedAt: now,
          preparing: true,
          progress: 0,
          preparingLabel: "Descargando vídeo…",
          externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        };

        videoStates.set(guildId, state);
        console.log(
          `[Activity] YouTube en guild ${guildId}: ${videoId} (descarga)`
        );
        broadcast(guildId, serializeVideo(state));
        attachYoutube(guildId, videoId);
        return;
      }

      // ── Rápido: si el vídeo cabe en RAM se sirve como MP4 normal; si no,
      //    ffmpeg lo remuxea al vuelo (sin guardar nada). ──
      detachYoutube(guildId);

      const state: VideoState = {
        sourceType: "youtube",
        animeId: "video-youtube",
        episodeId: videoId,
        animeTitle: "YouTube",
        episodeTitle: "Cargando vídeo…",
        src: "",
        positionMs: 0,
        paused: false,
        startedAt: now,
        preparing: true,
        progress: 0,
        preparingLabel: "Cargando vídeo…",
        externalUrl: `https://www.youtube.com/watch?v=${videoId}`,
      };

      videoStates.set(guildId, state);
      console.log(
        `[Activity] YouTube en guild ${guildId}: ${videoId} (rápido)`
      );
      broadcast(guildId, serializeVideo(state));

      void startYoutubeFast(guildId, videoId);
      return;
    }

    detachYoutube(guildId);

    // ── Vídeo directo: URL MP4/WebM o /media/... servido por nosotros. ──
    if (sourceType === "direct") {
      const src = String(message.src ?? message.url ?? "").trim();

      if (!isDirectVideoUrl(src)) {
        sendJson(ws, { type: "videoError", message: "URL directa no válida." });
        return;
      }

      const title = String(message.title ?? "").trim() || titleFromUrl(src);
      const state: VideoState = {
        sourceType: "direct",
        animeId: "video-direct",
        episodeId: src,
        animeTitle: "Vídeo",
        episodeTitle: title,
        src,
        positionMs: clampPosition(message.positionMs),
        paused: false,
        startedAt: now,
      };

      videoStates.set(guildId, state);
      console.log(`[Activity] Vídeo directo en guild ${guildId}: ${title}`);
      broadcast(guildId, serializeVideo(state));
      return;
    }

    // ── Anime local (comportamiento actual). ──
    const animeId = String(message.animeId ?? "");
    const episodeId = String(message.episodeId ?? "");

    const anime = scanLibrary().find((a) => a.id === animeId);
    const episode = getEpisode(animeId, episodeId);

    if (!anime || !episode) {
      sendJson(ws, { type: "videoError", message: "Episodio no encontrado." });
      return;
    }

    const state: VideoState = {
      sourceType: "local",
      animeId,
      episodeId,
      animeTitle: anime.title,
      episodeTitle: episode.title,
      src: `/media/${encodeURIComponent(animeId)}/${encodeURIComponent(episodeId)}`,
      positionMs: clampPosition(message.positionMs),
      paused: false,
      startedAt: now,
    };

    videoStates.set(guildId, state);
    console.log(
      `[Activity] Vídeo en guild ${guildId}: ${anime.title} · ${episode.title}`
    );
    broadcast(guildId, serializeVideo(state));
    return;
  }

  const state = videoStates.get(guildId);
  if (!state) return;

  if (type === "videoPause") {
    if (state.paused) return;
    state.positionMs = currentPositionMs(state);
    state.paused = true;
    broadcast(guildId, serializeVideo(state));
    return;
  }

  if (type === "videoResume") {
    if (!state.paused) return;
    state.startedAt = Date.now();
    state.paused = false;
    broadcast(guildId, serializeVideo(state));
    return;
  }

  if (type === "videoSeek") {
    state.positionMs = clampPosition(message.positionMs);
    state.startedAt = Date.now();
    // En streaming hay que recargar el flujo desde la nueva posición.
    if (state.stream) state.seekSeq = (state.seekSeq ?? 0) + 1;
    broadcast(guildId, serializeVideo(state));
    return;
  }

  if (type === "videoEnded") {
    const current = videoStates.get(guildId);
    if (!current) return;

    // Ignora los "ended" duplicados que mandan otros clientes ya avanzados.
    if (
      message.animeId !== current.animeId ||
      message.episodeId !== current.episodeId
    ) {
      return;
    }

    if (current.sourceType !== "local") {
      videoStates.delete(guildId);
      console.log(`[Activity] Fin en guild ${guildId}`);
      broadcast(guildId, { type: "videoStop" });
      return;
    }

    const anime = scanLibrary().find((a) => a.id === current.animeId);
    const index = anime
      ? anime.episodes.findIndex((e) => e.id === current.episodeId)
      : -1;
    const next = anime && index >= 0 ? anime.episodes[index + 1] : undefined;

    // Último episodio (o serie desaparecida): volver al menú.
    if (!anime || !next) {
      videoStates.delete(guildId);
      console.log(`[Activity] Fin de la serie en guild ${guildId}`);
      broadcast(guildId, { type: "videoStop" });
      return;
    }

    // Avance automático al siguiente episodio desde el segundo 0.
    const now = Date.now();
    const state: VideoState = {
      sourceType: "local",
      animeId: anime.id,
      episodeId: next.id,
      animeTitle: anime.title,
      episodeTitle: next.title,
      src: `/media/${encodeURIComponent(anime.id)}/${encodeURIComponent(next.id)}`,
      positionMs: 0,
      paused: false,
      startedAt: now,
    };

    videoStates.set(guildId, state);
    console.log(
      `[Activity] Siguiente episodio en guild ${guildId}: ${anime.title} · ${next.title}`
    );
    broadcast(guildId, serializeVideo(state));
    return;
  }

  if (type === "videoStop") {
    detachYoutube(guildId);
    videoStates.delete(guildId);
    console.log(`[Activity] Vídeo detenido en guild ${guildId}`);
    broadcast(guildId, { type: "videoStop" });
  }
}

// ─────────────────────────────────────────────
// API PÚBLICA (usada por el bot)
// ─────────────────────────────────────────────

/**
 * Marca que la canción especial está sonando en el guild.
 * NO toca el estado del vídeo. Guarda el estado para clientes tardíos.
 */
export function notifySpecialSong(
  guildId: string,
  payload: ActivityShowPayload
): void {
  try {
    if (!started) return;

    const state: ActivityShowPayload = {
      gif: payload.gif,
      title: payload.title,
    };

    gifStates.set(guildId, state);
    broadcast(guildId, { type: "show", ...state });
  } catch (err) {
    console.warn("[Activity] notifySpecialSong falló:", err);
  }
}

/**
 * Oculta el GIF (vuelve a la pantalla de espera).
 * NO detiene el vídeo: son estados independientes.
 */
export function notifyStop(guildId: string): void {
  try {
    if (!started) return;

    gifStates.set(guildId, null);
    broadcast(guildId, { type: "hide" });
  } catch (err) {
    console.warn("[Activity] notifyStop falló:", err);
  }
}

/**
 * Arranca Express + WebSocket. Idempotente: llamarlo dos veces no duplica.
 * Si el puerto está ocupado, lo registra y sigue sin romper el bot.
 */
export function startActivityServer(): void {
  if (started) return;

  const port = Number(process.env.ACTIVITY_PORT || DEFAULT_PORT);
  localBaseUrl = `http://127.0.0.1:${port}`;

  try {
    const app = express();
    app.disable("x-powered-by");

    // ── Biblioteca de anime ──
    app.get("/api/library", (_req, res) => {
      try {
        res.setHeader("Cache-Control", "no-store");
        res.json({ animes: publicLibrary() });
      } catch (err) {
        console.warn("[Activity] /api/library falló:", err);
        res.status(500).json({ error: "library_failed" });
      }
    });

    // ── Vídeo local con soporte de Range (res.sendFile lo hace solo) ──
    app.get("/media/:animeId/:episodeId", (req, res) => {
      const animeId = req.params.animeId;
      const episodeId = req.params.episodeId;
      const episode = getEpisode(animeId, episodeId);

      if (!episode) {
        res.status(404).json({ error: "not_found" });
        return;
      }

      res.setHeader("Content-Type", episode.mime);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "no-store");

      res.sendFile(
        episode.file,
        { headers: { "Content-Type": episode.mime } },
        (err) => {
          if (!err) return;
          // El cliente suele abortar al hacer seek; no es un error real.
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ECONNABORTED" || code === "EPIPE") return;
          if (!res.headersSent) {
            res.status(500).json({ error: "send_failed" });
          }
        }
      );
    });

    // ── YouTube: MP4 ya descargado y mezclado en local (con Range) ──
    app.get("/yt/:videoId", (req, res) => {
      const videoId = String(req.params.videoId ?? "");

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      const file = youtubeFile(videoId);
      if (!file) {
        res.status(425).json({ error: "preparing" });
        return;
      }

      const headers = { "Content-Type": "video/mp4" };
      res.setHeader("Content-Type", headers["Content-Type"]);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "no-store");

      res.sendFile(file, { headers, dotfiles: "allow" }, (err) => {
        if (!err) return;
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ECONNABORTED" || code === "EPIPE") return;
        if (!res.headersSent) {
          res.status(500).json({ error: "send_failed" });
        }
      });
    });

    // Estado de la preparación (útil para depurar).
    app.get("/api/youtube/:videoId", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json({ job: youtubeStatus(String(req.params.videoId ?? "")) });
    });

    // ── YouTube rápido: MP4 completo en RAM (con Range) ────────────────
    app.get("/yt-mem/:videoId", async (req, res) => {
      const videoId = String(req.params.videoId ?? "");

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      let buffered: BufferedYoutube | null;
      try {
        buffered = await getBufferedYoutube(videoId, `http://127.0.0.1:${port}`);
      } catch (err) {
        if (!res.headersSent) {
          res.status(502).json({
            error: "buffer_failed",
            message: (err as Error).message,
          });
        }
        return;
      }

      if (!buffered) {
        // No cabe en RAM o el remux falló: el cliente debe usar /yt-stream.
        res.status(409).json({ error: "buffer_unavailable" });
        return;
      }

      const size = buffered.buffer.length;
      const range = parseByteRange(String(req.headers.range ?? "").trim(), size);

      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "private, max-age=0, no-cache");

      if (range === "invalid") {
        res.status(416);
        res.setHeader("Content-Range", `bytes */${size}`);
        res.end();
        return;
      }

      if (range) {
        const chunk = buffered.buffer.subarray(range.start, range.end + 1);
        res.status(206);
        res.setHeader(
          "Content-Range",
          `bytes ${range.start}-${range.end}/${size}`
        );
        res.setHeader("Content-Length", String(chunk.length));
        if (req.method === "HEAD") res.end();
        else res.end(chunk);
        return;
      }

      res.status(200);
      res.setHeader("Content-Length", String(size));
      if (req.method === "HEAD") res.end();
      else res.end(buffered.buffer);
    });

    // ── YouTube streaming ──────────────────────────────────────────────
    // Proxy de las URLs de googlevideo para ffmpeg. Existe porque
    // googlevideo rechaza los rangos por sufijo (bytes=-N) que ffmpeg usa
    // al abrir o seekear un MP4 fragmentado; aquí se traducen.
    app.get("/yt-raw/:videoId/:kind", async (req, res) => {
      const videoId = String(req.params.videoId ?? "");
      const kind = req.params.kind === "a" ? "audio" : "video";

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      let sources;
      try {
        sources = await resolveStreamSources(videoId);
      } catch (err) {
        if (!res.headersSent) {
          res.status(502).json({ error: "source_failed", message: (err as Error).message });
        }
        return;
      }

      const target = kind === "audio" ? sources.audioUrl : sources.videoUrl;
      const size = kind === "audio" ? sources.audioSize : sources.videoSize;

      if (!target) {
        res.status(404).json({ error: "not_available" });
        return;
      }

      let range = req.headers.range?.trim();
      if (range && size > 0) {
        const suffix = /^bytes=-(\d+)$/.exec(range);
        if (suffix) {
          const wanted = Math.min(Number(suffix[1]), size);
          range = `bytes=${size - wanted}-${size - 1}`;
        }
      }

      const controller = new AbortController();
      res.on("close", () => controller.abort());

      try {
        const upstream = await fetch(target, {
          headers: range ? { Range: range } : {},
          signal: controller.signal,
        });

        res.status(upstream.status);
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Cache-Control", "no-store");

        const copy = (name: string): void => {
          const value = upstream.headers.get(name);
          if (value) res.setHeader(name, value);
        };
        copy("content-type");
        copy("content-length");
        copy("content-range");

        if (!upstream.body) {
          res.end();
          return;
        }

        const reader = upstream.body.getReader();

        const pump = async (): Promise<void> => {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!res.write(Buffer.from(value))) {
              await new Promise<void>((resolve) => res.once("drain", resolve));
            }
          }
          res.end();
        };

        pump().catch(() => {
          try { res.destroy(); } catch { /* ignorar */ }
        });
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        if (!res.headersSent) {
          res.status(502).json({ error: "upstream_failed" });
        } else {
          res.destroy();
        }
      }
    });

    // Remuxea YouTube al vuelo con ffmpeg (MP4 fragmentado por stdout).
    // `?t=` es la posición inicial en segundos; no se guarda nada en disco.
    app.get("/yt-stream/:videoId", async (req, res) => {
      const videoId = String(req.params.videoId ?? "");

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      const start = Number(req.query.t ?? 0);
      const startSeconds = Number.isFinite(start) && start > 0 ? start : 0;

      let sources;
      try {
        sources = await resolveStreamSources(videoId);
      } catch (err) {
        res.status(502).json({
          error: "source_failed",
          message: (err as Error).message,
        });
        return;
      }

      let child: ReturnType<typeof spawnStreamProcess>;
      try {
        child = spawnStreamProcess(
          sources,
          startSeconds,
          `http://127.0.0.1:${port}`
        );
      } catch (err) {
        res.status(500).json({ error: "ffmpeg_failed" });
        return;
      }

      const ua = String(req.headers["user-agent"] ?? "").slice(0, 160);
      const range = String(req.headers.range ?? "-");
      let stderr = "";
      let sent = 0;
      let started = false;

      const stop = (): void => {
        try { child.kill(); } catch { /* ignorar */ }
      };

      child.stderr?.on("data", (chunk) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-6000);
      });

      // No se mandan cabeceras hasta tener el primer byte de ffmpeg: así un
      // fallo al arrancar se puede responder como 502 y no como un 200 vacío.
      child.stdout?.once("data", (chunk) => {
        if (res.writableEnded || res.destroyed) {
          stop();
          return;
        }

        started = true;
        sent = chunk.length;

        res.status(200);
        res.setHeader("Content-Type", "video/mp4");
        // Es un flujo en vivo, no un MP4 con longitudes: que el navegador no
        // intente pedir rangos de bytes (no se pueden reanudar).
        res.setHeader("Accept-Ranges", "none");
        res.setHeader("Cache-Control", "no-store");
        res.flushHeaders();
        res.write(chunk);

        child.stdout?.on("data", (rest) => {
          sent += rest.length;
        });
        child.stdout?.pipe(res);
      });

      res.on("close", () => {
        console.log(
          `[Activity] /yt-stream ${videoId} t=${startSeconds} cerrado ` +
            `(bytes=${sent}, fin=${res.writableFinished}, ua="${ua}", range=${range})`
        );
        stop();
      });

      child.on("error", (err) => {
        console.warn(`[Activity] ffmpeg (${videoId}) no arrancó:`, err);
        if (!res.headersSent) res.status(500).json({ error: "ffmpeg_failed" });
        else res.destroy();
      });

      child.on("close", (code) => {
        if (!started) {
          console.warn(
            `[Activity] /yt-stream ${videoId} sin datos (code=${code}, t=${startSeconds}): ${stderr.slice(-400)}`
          );
          if (!res.headersSent) {
            res.status(502).json({ error: "ffmpeg_failed" });
          } else {
            try { res.end(); } catch { /* ignorar */ }
          }
          return;
        }

        console.log(
          `[Activity] /yt-stream ${videoId} fin (code=${code}, bytes=${sent}, t=${startSeconds})`
        );
        try { if (!res.writableEnded) res.end(); } catch { /* ignorar */ }
      });
    });

    // Frontend compilado + ardilla.gif
    app.use(
      express.static(PUBLIC_DIR, {
        index: "index.html",
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".gif")) {
            res.setHeader("Cache-Control", "public, max-age=86400");
          } else if (filePath.endsWith(".html")) {
            // El HTML debe revalidarse: los assets llevan hash en el nombre.
            res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          } else {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      })
    );

    // El client ID no es secreto (es público en la app de Discord).
    // Permite que el frontend funcione sin VITE_CLIENT_ID en el build.
    app.get("/config.json", (_req, res) => {
      res.json({ clientId: process.env.CLIENT_ID ?? "" });
    });

    app.get("/healthz", (_req, res) => {
      res.json({
        ok: true,
        guilds: gifStates.size,
        videos: videoStates.size,
        clients: clients.size,
      });
    });

    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, path: "/ws" });

    wss.on("connection", (ws, req) => {
      let guildId = "";

      try {
        const url = new URL(req.url ?? "/ws", "http://localhost");
        guildId = url.searchParams.get("guild")?.trim() ?? "";
      } catch {
        guildId = "";
      }

      if (!guildId) {
        ws.close(4000, "missing guild");
        return;
      }

      let sockets = clients.get(guildId);
      if (!sockets) {
        sockets = new Set<WebSocket>();
        clients.set(guildId, sockets);
      }
      sockets.add(ws);

      console.log(
        `[Activity] Cliente conectado (guild ${guildId}, ${sockets.size} activo/s)`
      );

      // Estado inmediato para clientes que llegan tarde.
      sendJson(ws, { type: "library", animes: publicLibrary() });

      const gifState = gifStates.get(guildId);
      if (gifState) {
        sendJson(ws, { type: "show", gif: gifState.gif, title: gifState.title });
      } else {
        sendJson(ws, { type: "hide" });
      }

      const videoState = videoStates.get(guildId);
      if (videoState) {
        sendJson(ws, serializeVideo(videoState));
      } else {
        sendJson(ws, { type: "videoStop" });
      }

      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;

      ws.on("pong", () => {
        (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
      });

      ws.on("message", (raw) => {
        let message: ClientMessage;

        try {
          message = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          return;
        }

        if (!message || typeof message !== "object") return;

        try {
          handleVideoMessage(guildId, ws, message);
        } catch (err) {
          console.warn("[Activity] Mensaje de vídeo inválido:", err);
        }
      });

      ws.on("close", () => {
        const set = clients.get(guildId);
        if (!set) return;

        set.delete(ws);
        if (set.size === 0) clients.delete(guildId);

        console.log(
          `[Activity] Cliente desconectado (guild ${guildId}, ${set.size} activo/s)`
        );
      });

      ws.on("error", (err) => {
        console.warn(`[Activity] Error de WebSocket (guild ${guildId}):`, err);
      });
    });

    // Ping periódico para detectar conexiones muertas.
    heartbeat = setInterval(() => {
      for (const sockets of clients.values()) {
        for (const ws of sockets) {
          const alive = (ws as WebSocket & { isAlive?: boolean }).isAlive;
          if (alive === false) {
            ws.terminate();
            continue;
          }
          (ws as WebSocket & { isAlive?: boolean }).isAlive = false;
          try { ws.ping(); } catch { /* ignorar */ }
        }
      }
    }, 30_000);
    heartbeat.unref?.();

    // Re-sincroniza la posición cada 10 s para corregir deriva entre clientes.
    // En streaming no se hace: recargar el flujo cada 10 s cortaría el vídeo.
    videoSync = setInterval(() => {
      for (const [guildId, state] of videoStates) {
        if (state.paused || state.stream) continue;
        if ((clients.get(guildId)?.size ?? 0) === 0) continue;
        broadcast(guildId, serializeVideo(state));
      }
    }, 10_000);
    videoSync.unref?.();

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        console.error(
          `[Activity] El puerto ${port} está ocupado. La Actividad no arrancará (la música sigue funcionando).`
        );
      } else {
        console.error("[Activity] Error del servidor:", err);
      }
      started = false;
    });

    server.listen(port, () => {
      started = true;
      console.log(`[Activity] Servidor escuchando en el puerto ${port} (IPv4 + IPv6)`);
      console.log(`[Activity] WebSocket en ws://localhost:${port}/ws?guild=ID`);
      console.log(`[Activity] Estáticos desde ${PUBLIC_DIR}`);
    });

    httpServer = server;
    socketServer = wss;
  } catch (err) {
    console.error("[Activity] No se pudo iniciar el servidor:", err);
    started = false;
  }
}

/**
 * Cierra el servidor (útil para tests o apagado ordenado).
 */
export function stopActivityServer(): void {
  try {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    if (videoSync) {
      clearInterval(videoSync);
      videoSync = null;
    }
    for (const sockets of clients.values()) {
      for (const ws of sockets) {
        try { ws.close(1001, "server shutting down"); } catch { /* ignorar */ }
      }
    }
    clients.clear();
    gifStates.clear();
    videoStates.clear();
    for (const guildId of [...youtubeSubs.keys()]) detachYoutube(guildId);
    socketServer?.close();
    httpServer?.close();
  } catch (err) {
    console.warn("[Activity] Error cerrando el servidor:", err);
  } finally {
    socketServer = null;
    httpServer = null;
    started = false;
  }
}
