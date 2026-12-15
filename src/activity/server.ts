// ─────────────────────────────────────────────
// SERVIDOR DE LA ACTIVIDAD (Embedded App)
// ─────────────────────────────────────────────
// Express sirve el frontend compilado en /public y el GIF especial. El
// WebSocket autenticado en /ws?session=... mantiene el estado por servidor:
// GIF (canción especial) y vídeo (YouTube/directo) son estados INDEPENDIENTES.
//
// Seguridad: sesión firmada corta emitida tras verificar la Activity con
// Discord (ver ./auth.ts), token temporal para medios, validación y
// rate limiting, anti-SSRF, y escucha solo en 127.0.0.1.
//
// Este servidor vive dentro del mismo proceso que el bot. Un fallo aquí
// NUNCA debe tumbar la reproducción de música: todas las funciones públicas
// capturan sus propios errores.

import express, {
  type NextFunction,
  type Request,
  type Response as ExpressResponse,
} from "express";
import http from "http";
import path from "path";
import crypto from "crypto";
import { WebSocketServer, WebSocket } from "ws";
import {
  YOUTUBE_DEFAULT_HEADERS,
  getBufferedYoutube,
  invalidateStreamSources,
  isValidYoutubeId,
  normalizeCodec,
  prepareYoutube,
  preferredCodecs,
  probeActualCodec,
  resolveStreamSources,
  setInternalAuthToken,
  spawnStreamProcess,
  youtubeFile,
  youtubeStatus,
  type BufferedYoutube,
  type StreamSources,
  type YoutubeJob,
} from "./youtube";
import {
  ActivityAuthError,
  createActivitySession,
  issueMediaToken,
  verifyActivityToken,
  type ActivitySession,
} from "./auth";
import {
  SlidingWindowRateLimiter,
  isPublicHttpUrl,
  safeEqual,
} from "./security";

export interface ActivityShowPayload {
  /** Ruta pública del GIF, p. ej. "/ardilla.gif". */
  gif: string;
  /** Título de la canción que se está mostrando. */
  title: string;
}

/** Estado autoritativo del vídeo de un guild. */
type VideoSourceType = "direct" | "youtube";

/**
 * Elemento de la cola de vídeos (YouTube o vídeo directo). La cola es por
 * guild y vive en el servidor: todos los clientes ven la misma y sobrevive
 * a que alguien cierre o recargue la Actividad.
 */
interface QueueItem {
  id: string;
  sourceType: "youtube" | "direct";
  videoId?: string;
  src: string;
  title: string;
  /** YouTube: "stream" (rápido) o "download" (calidad). */
  mode: "stream" | "download";
}

interface VideoState {
  sourceType: VideoSourceType;
  /** Identificador estable: ID de YouTube o URL del vídeo directo. */
  sourceId: string;
  /** Título visible en el reproductor. */
  title: string;
  /** YouTube: ID del vídeo (para reintentos de códec y enlaces externos). */
  youtubeId?: string;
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
  /** Códec real que el servidor dice haber enviado (`av01`/`vp09`/`avc1`/...). */
  codec?: string;
  /** Códec pedido (`av01`/`vp09`/`avc1`). */
  requestedCodec?: string;
  /**
   * YouTube streaming: URL del MP4 en RAM cuando el buffer de fondo ya está
   * listo. Los clientes que entran después la usan (Range/seek instantáneos)
   * sin cortar a quien ya está viendo el flujo.
   */
  memSrc?: string;
}

interface ClientMessage {
  type?: string;
  sourceType?: VideoSourceType;
  /** videoEnded: identificador de la fuente que terminó. */
  sourceId?: string;
  positionMs?: number;
  src?: string;
  url?: string;
  title?: string;
  videoId?: string;
  /** YouTube: "stream" (por defecto, sin disco) o "download" (se guarda). */
  playMode?: "stream" | "download";
  /** videoCodecFailed: códec que falló (`av01`/`vp09`/`avc1`/...). */
  codec?: string;
  /** videoCodecFailed: ruta actual (`mem`|`stream`|`download`). */
  route?: "mem" | "stream" | "download";
  /** Cola: id del elemento que se quiere quitar o reproducir. */
  queueId?: string;
}

const DEFAULT_PORT = 3000;
/** Base local que usa ffmpeg para leer de /yt-raw (se fija al arrancar). */
let localBaseUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
/** Secreto de arranque para que ffmpeg pueda leer /yt-raw sin sesión de usuario. */
let internalRequestToken = "";

// ─────────────────────────────────────────────
// VALIDACIÓN DE MENSAJES DEL WEBSOCKET
// ─────────────────────────────────────────────
// Todo lo que llega del cliente se considera hostil: se limita el tipo, el
// tamaño de cada campo y el rango de los números antes de tocar el estado.

const MESSAGE_TYPES = new Set([
  "queueAdd",
  "queueRemove",
  "queuePlay",
  "queueClear",
  "videoCodecFailed",
  "videoPlay",
  "videoPause",
  "videoResume",
  "videoSeek",
  "videoSkip",
  "videoEnded",
  "videoStop",
]);

function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.slice(0, maxLength);
}

function boundedNumber(value: unknown, max: number): number | undefined {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.min(max, Math.round(num));
}

function sanitizeClientMessage(raw: unknown): ClientMessage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const input = raw as Record<string, unknown>;
  const type = input.type;
  if (typeof type !== "string" || !MESSAGE_TYPES.has(type)) return null;

  const message: ClientMessage = { type };

  if (input.sourceType === "direct" || input.sourceType === "youtube") {
    message.sourceType = input.sourceType;
  }

  if (input.playMode === "stream" || input.playMode === "download") {
    message.playMode = input.playMode;
  }

  if (input.route === "mem" || input.route === "stream" || input.route === "download") {
    message.route = input.route;
  }

  message.sourceId = boundedString(input.sourceId, 2048);
  message.videoId = boundedString(input.videoId, 40);
  message.queueId = boundedString(input.queueId, 80);
  message.codec = boundedString(input.codec, 24);
  message.title = boundedString(input.title, 200);
  message.src = boundedString(input.src, 2048);
  message.url = boundedString(input.url, 2048);
  message.positionMs = boundedNumber(input.positionMs, 24 * 60 * 60 * 1000);

  return message;
}


const clients = new Map<string, Set<WebSocket>>();
const gifStates = new Map<string, ActivityShowPayload>();
const videoStates = new Map<string, VideoState>();
const videoQueues = new Map<string, QueueItem[]>();
const youtubeSubs = new Map<string, () => void>();
/** Títulos de YouTube ya resueltos (oEmbed), para no repetir peticiones. */
const youtubeTitleCache = new Map<string, string>();

// Fallback de códec por guild (memoria; TTL 30 min).
const CODEC_TTL_MS = 30 * 60_000;
const NO_CODEC_TEXT =
  "Este video no se puede reproducir en tu Discord. Usa 'Abrir en YouTube'.";
const guildCodecFailures = new Map<string, Map<string, number>>();
const guildSuccessfulCodec = new Map<string, { codec: string; expiresAt: number }>();

function guildKey(guildId: string): string {
  return guildId || "unknown";
}

function markGuildCodecFailed(guildId: string, codec: string): void {
  const g = guildKey(guildId);
  let map = guildCodecFailures.get(g);
  if (!map) {
    map = new Map<string, number>();
    guildCodecFailures.set(g, map);
  }
  map.set(normalizeCodec(codec), Date.now() + CODEC_TTL_MS);
}

function isGuildCodecFailed(guildId: string, codec: string): boolean {
  const g = guildKey(guildId);
  const map = guildCodecFailures.get(g);
  if (!map) return false;

  const until = map.get(normalizeCodec(codec));
  if (until === undefined) return false;
  if (until <= Date.now()) {
    map.delete(normalizeCodec(codec));
    if (map.size === 0) guildCodecFailures.delete(g);
    return false;
  }
  return true;
}

function markGuildCodecSuccess(guildId: string, codec: string): void {
  const normalized = normalizeCodec(codec);
  if (normalized === "unknown") return;

  guildSuccessfulCodec.set(guildKey(guildId), {
    codec: normalized,
    expiresAt: Date.now() + CODEC_TTL_MS,
  });
}

function guildSuccessful(guildId: string): string | null {
  const entry = guildSuccessfulCodec.get(guildKey(guildId));
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    guildSuccessfulCodec.delete(guildKey(guildId));
    return null;
  }
  return entry.codec;
}

/** Códecs base `YT_PREFERRED_CODECS` + éxito por guild - fallidos por guild. */
function orderedCodecsForGuild(guildId: string): string[] {
  const base = preferredCodecs();
  const successful = guildSuccessful(guildId);
  const ordered: string[] = [];

  // Último códec que funcionó para este guild primero.
  if (successful && !isGuildCodecFailed(guildId, successful)) ordered.push(successful);

  for (const codec of base) {
    if (isGuildCodecFailed(guildId, codec)) continue;
    if (!ordered.includes(codec)) ordered.push(codec);
  }

  // Nunca vacío: si todos fallaron, ordenar base y `videoCodecFailed` decide.
  return ordered.length > 0 ? ordered : [...base];
}

/** `videoCodecFailed`: si no quedan códecs, `videoError` + botón YouTube. */
export const NO_CODEC_VIDEO_ERROR_TEXT = NO_CODEC_TEXT;

/** Una línea por intento (bot.log). */
function logCodecAttempt(opts: {
  guildId: string;
  videoId: string;
  requestedCodec: string;
  actualCodec: string;
  route: "mem" | "stream" | "download";
  result: "ok" | "failed";
}): void {
  console.log(
    "[Activity] codecAttempt",
    JSON.stringify({
      at: new Date().toISOString(),
      guildId: opts.guildId,
      videoId: opts.videoId,
      codecPedido: opts.requestedCodec,
      codecReal: opts.actualCodec,
      route: opts.route,
      result: opts.result,
    })
  );
}

function youtubeExternalUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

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
    sourceId: state.sourceId,
    title: state.title,
    youtubeId: state.youtubeId ?? null,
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
    /** Códec que el servidor dice haber enviado (para el fallback de códec). */
    codec: state.codec ?? null,
    requestedCodec: state.requestedCodec ?? null,
    memSrc: state.memSrc ?? null,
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

  // Anti-SSRF: solo http(s) público, nunca localhost/IP privada/intranet.
  return isPublicHttpUrl(value);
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
// COLA DE VÍDEOS (por guild)
// ─────────────────────────────────────────────

const MAX_QUEUE_ITEMS = 100;

function newQueueId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function publicQueuePayload(guildId: string) {
  const items = videoQueues.get(guildId) ?? [];
  return {
    type: "queue" as const,
    items: items.map((item) => ({
      id: item.id,
      sourceType: item.sourceType,
      videoId: item.videoId ?? null,
      title: item.title,
      mode: item.mode,
    })),
  };
}

function broadcastQueue(guildId: string): void {
  broadcast(guildId, publicQueuePayload(guildId));
}

/**
 * Título de un vídeo de YouTube vía oEmbed (ligero, sin cookies ni yt-dlp).
 * Si falla, el elemento se queda con el ID como título.
 */
async function fetchYoutubeTitle(videoId: string): Promise<string | null> {
  const cached = youtubeTitleCache.get(videoId);
  if (cached) return cached;

  try {
    const target = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${target}&format=json`,
      { headers: YOUTUBE_DEFAULT_HEADERS, signal: AbortSignal.timeout(6_000) }
    );
    if (!res.ok) return null;

    const data = (await res.json()) as { title?: unknown };
    const title =
      typeof data.title === "string" ? data.title.trim().slice(0, 200) : "";
    if (!title) return null;

    youtubeTitleCache.set(videoId, title);
    return title;
  } catch {
    return null;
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
  if (!state || state.sourceType !== "youtube" || state.sourceId !== videoId) return;

  if (job.status === "error") {
    videoStates.delete(guildId);
    detachYoutube(guildId);
    console.warn(`[Activity] YouTube falló en guild ${guildId}: ${job.error}`);
    // Part 8: resultado fallido; `videoCodecFailed` puede iniciar retry.
    logCodecAttempt({
      guildId,
      videoId,
      requestedCodec: job.requestedCodec ?? "unknown",
      actualCodec: job.codec || "unknown",
      route: "download",
      result: "failed",
    });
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
    if (job.title) state.title = job.title;
    if (job.durationMs) state.durationMs = job.durationMs;

    state.codec = job.codec || state.codec || "unknown";
    state.requestedCodec = job.requestedCodec ?? state.requestedCodec;
    state.src = `/yt/${videoId}?codec=${encodeURIComponent(state.codec)}`;

    // Part 8: hora, videoId, códec pedido, códec real, ruta, resultado.
    logCodecAttempt({
      guildId,
      videoId,
      requestedCodec: job.requestedCodec ?? state.requestedCodec ?? "unknown",
      actualCodec: state.codec,
      route: "download",
      result: "ok",
    });
    markGuildCodecSuccess(guildId, state.codec);

    console.log(
      `[Activity] YouTube listo en guild ${guildId}: ${state.title}`
    );
    broadcast(guildId, serializeVideo(state));
    detachYoutube(guildId);
    return;
  }

  // Descargando/mezclando: se avisa como mucho cada 2 % para no saturar el WS.
  const progress = Math.round(job.progress);
  const title = job.title || state.title;
  const changed =
    state.preparing !== true ||
    Math.abs((state.progress ?? 0) - progress) >= 2 ||
    state.title !== title;

  state.preparing = true;
  state.paused = true;
  state.progress = progress;
  state.title = title;

  if (changed) {
    broadcast(guildId, serializeVideo(state));
  }
}

function attachYoutube(guildId: string, videoId: string, codecs?: readonly string[]): void {
  detachYoutube(guildId);

  try {
    const ordered = codecs ?? orderedCodecsForGuild(guildId);
    const { unsubscribe } = prepareYoutube(videoId, (job) => {
      try {
        onYoutubeJob(guildId, videoId, job);
      } catch (err) {
        console.warn(`[Activity] Error actualizando YouTube (guild ${guildId}):`, err);
      }
    }, ordered);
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
 * Margen máximo (ms) que esperamos al buffer en RAM antes de arrancar por
 * streaming. `YT_FAST_START_SECONDS` (default 4). Mantiene el arranque rápido
 * sin renunciar a que el buffer se siga construyendo en segundo plano.
 */
function fastStartWaitMs(): number {
  const seconds = Number(process.env.YT_FAST_START_SECONDS ?? 4);
  const valid =
    Number.isFinite(seconds) && seconds > 0 ? Math.min(30, seconds) : 4;
  return Math.max(1, valid) * 1000;
}

/**
 * Modo Rápido: resuelve las fuentes y, si el vídeo cabe en el límite, lo
 * sirve desde RAM con /yt-mem (MP4 normal, duración y Range conocidos). Si no
 * cabe o el remux falla, cae al streaming fragmentado /yt-stream de siempre.
 */
async function startYoutubeFast(
  guildId: string,
  videoId: string,
  codecs?: readonly string[]
): Promise<void> {
  try {
    const ordered = codecs ?? orderedCodecsForGuild(guildId);
    const requestedCodec = ordered[0] ?? preferredCodecs()[0] ?? "av01";

    const preparingState = videoStates.get(guildId);
    if (!preparingState || preparingState.sourceId !== videoId) return;

    // Fuentes y buffer arrancan en paralelo. No esperamos a yt-dlp para
    // decidir la ruta: el título/duración/códec llegan después y solo
    // actualizan el estado (no bloquean el primer fotograma).
    const sourcesPromise = resolveStreamSources(videoId, ordered);
    sourcesPromise.catch(() => {});

    let bufferedVideo: Awaited<ReturnType<typeof getBufferedYoutube>> = null;

    // Arranque rápido: no bloqueamos la reproducción esperando a que se
    // descargue el MP4 completo. Damos un margen corto; si no está listo,
    // empezamos por streaming y el remux sigue en segundo plano.
    const bufferStartedAt = Date.now();
    let bufferError: string | null = null;

    // Si el arranque rápido cae a streaming, este controlador cancela la
    // descarga del MP4 en RAM. Sin esto, el búfer y el flujo descargarían el
    // mismo vídeo a la vez y YouTube responde 403 por exceso de peticiones.
    const bufferAbort = new AbortController();

    const bufferPromise = getBufferedYoutube(
      videoId,
      localBaseUrl,
      (percent) => {
        const current = videoStates.get(guildId);
        if (!current || current.sourceId !== videoId || !current.preparing) {
          return;
        }
        current.progress = Math.max(0, Math.min(99, Math.round(percent)));
        broadcast(guildId, serializeVideo(current));
      },
      ordered,
      bufferAbort.signal
    );

    // Si gana el timeout, este rechazo no debe quedar sin manejar.
    bufferPromise.catch(() => {});

    const waitMs = fastStartWaitMs();
    let timedOut = false;
    const winner = await Promise.race([
      bufferPromise
        .then((value) => ({ value }))
        .catch((err) => {
          const message = (err as Error).message || "unknown_buffer_error";
          bufferError = message;
          // Cancelar el búfer al elegir streaming es normal, no un fallo.
          if (!/cancelada/i.test(message)) {
            console.warn(
              `[Activity] Buffer en RAM falló (${videoId}); se usa streaming:`,
              message
            );
          }
          return { value: null as BufferedYoutube | null };
        }),
      new Promise<{ value: BufferedYoutube | null }>((resolve) => {
        const timer = setTimeout(() => {
          timedOut = true;
          resolve({ value: null });
        }, waitMs);
        timer.unref?.();
      }),
    ]);

    bufferedVideo = winner.value;

    // Se eligió streaming: cancelar el búfer para no descargar dos veces.
    if (!bufferedVideo) bufferAbort.abort();

    // Streaming elegido: cuando el buffer termine, se publica `memSrc` para
    // que los clientes que entren después usen el MP4 en RAM (Range/seek
    // instantáneos) sin interrumpir a quien ya está viendo el flujo.
    if (!bufferedVideo) {
      bufferPromise
        .then((value) => {
          if (!value) return;
          const current = videoStates.get(guildId);
          if (!current || current.sourceId !== videoId) return;
          current.memSrc = `/yt-mem/${videoId}?codec=${encodeURIComponent(
            requestedCodec
          )}`;
          if (current.stream) broadcast(guildId, serializeVideo(current));
        })
        .catch(() => {});
    }

    // Debug temporal; una sola línea. NO cambia la ruta ni el resto.
    const bufferMs = Date.now() - bufferStartedAt;
    const bufferRoute = bufferedVideo ? "mem" : "stream";
    const fallbackReason = bufferedVideo
      ? null
      : bufferError ??
        (timedOut
          ? `fast_start_timeout_${waitMs}ms`
          : "getBufferedYoutube_returned_null");

    console.log(
      "[Activity] startYoutubeFast",
      JSON.stringify({
        at: new Date().toISOString(),
        videoId,
        guildId,
        route: bufferRoute,
        fallbackReason,
        bufferMs,
      })
    );

    const current = videoStates.get(guildId);
    if (!current || current.sourceId !== videoId) return;

    const actualCodec = bufferedVideo?.codec ?? requestedCodec;

    if (bufferedVideo) {
      current.src = `/yt-mem/${videoId}?codec=${encodeURIComponent(requestedCodec)}`;
      current.stream = false;
      current.preparing = false;
      current.progress = 100;
      current.durationMs = bufferedVideo.durationMs || current.durationMs;
      current.title = bufferedVideo.title || current.title;
    } else {
      current.src = `/yt-stream/${videoId}?t=0&codec=${encodeURIComponent(requestedCodec)}`;
      current.stream = true;
      current.seekSeq = 0;
      current.preparing = false;
      current.progress = undefined;
      current.preparingLabel = undefined;
    }

    current.codec = actualCodec;
    current.requestedCodec = requestedCodec;

    // Empieza desde cero cuando el vídeo ya se puede abrir.
    current.positionMs = 0;
    current.startedAt = Date.now();

    // Part 8: una línea por intento. En streaming el códec real lo confirma
    // yt-dlp un poco después; cuando llega se actualiza el estado.
    if (bufferedVideo) {
      logCodecAttempt({
        guildId,
        videoId,
        requestedCodec,
        actualCodec: bufferedVideo.codec,
        route: "mem",
        result: "ok",
      });
      markGuildCodecSuccess(guildId, bufferedVideo.codec);
    } else {
      sourcesPromise
        .then((sources) => {
          const latest = videoStates.get(guildId);
          if (latest && latest.sourceId === videoId) {
            if (sources.title) latest.title = sources.title;
            if (sources.durationMs > 0) latest.durationMs = sources.durationMs;
            if (sources.codec && sources.codec !== "unknown") {
              latest.codec = sources.codec;
            }
            if (latest.stream) broadcast(guildId, serializeVideo(latest));
          }

          const codec = sources.codec || requestedCodec;
          logCodecAttempt({
            guildId,
            videoId,
            requestedCodec,
            actualCodec: codec,
            route: "stream",
            result: "ok",
          });
          markGuildCodecSuccess(guildId, codec);
        })
        .catch((err) => {
          // Fallo transitorio de yt-dlp (p. ej. límite temporal de YouTube):
          // NO se mata el estado. `/yt-stream` vuelve a resolver por su cuenta
          // y puede recuperarse; el cliente reintenta el flujo si hace falta.
          console.warn(
            `[Activity] Fuentes de YouTube no disponibles (${videoId}); ` +
              `el flujo reintentará:`,
            (err as Error).message
          );
          logCodecAttempt({
            guildId,
            videoId,
            requestedCodec,
            actualCodec: requestedCodec,
            route: "stream",
            result: "failed",
          });
        });
    }

    broadcast(guildId, serializeVideo(current));

    console.log(
      `[Activity] YouTube listo en guild ${guildId}: ${videoId} ` +
        `(${bufferedVideo ? "memoria" : "streaming"})`
    );
  } catch (err) {
    const current = videoStates.get(guildId);
    if (!current || current.sourceId !== videoId) return;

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

/** Crea el estado y arranca un vídeo de YouTube (Rápido o Calidad). */
function playYoutubeVideo(
  guildId: string,
  videoId: string,
  mode: "stream" | "download"
): void {
  const now = Date.now();
  detachYoutube(guildId);

  if (mode === "download") {
    const state: VideoState = {
      sourceType: "youtube",
      sourceId: videoId,
      youtubeId: videoId,
      title: "Preparando vídeo…",
      src: `/yt/${videoId}`,
      positionMs: 0,
      paused: true,
      startedAt: now,
      preparing: true,
      progress: 0,
      preparingLabel: "Descargando vídeo…",
      externalUrl: youtubeExternalUrl(videoId),
    };

    videoStates.set(guildId, state);
    console.log(`[Activity] YouTube en guild ${guildId}: ${videoId} (descarga)`);
    broadcast(guildId, serializeVideo(state));
    attachYoutube(guildId, videoId);
    return;
  }

  // ── Rápido: si el vídeo cabe en RAM se sirve como MP4 normal; si no,
  //    ffmpeg lo remuxea al vuelo (sin guardar nada). ──
  const state: VideoState = {
    sourceType: "youtube",
    sourceId: videoId,
    youtubeId: videoId,
    title: youtubeTitleCache.get(videoId) ?? "Cargando vídeo…",
    src: "",
    positionMs: 0,
    paused: false,
    startedAt: now,
    preparing: true,
    progress: 0,
    preparingLabel: "Cargando vídeo…",
    externalUrl: youtubeExternalUrl(videoId),
  };

  videoStates.set(guildId, state);
  console.log(`[Activity] YouTube en guild ${guildId}: ${videoId} (rápido)`);
  broadcast(guildId, serializeVideo(state));

  void startYoutubeFast(guildId, videoId);
}

/** Crea el estado y arranca un vídeo directo (MP4/WebM por URL). */
function playDirectVideo(guildId: string, src: string, title: string): void {
  const state: VideoState = {
    sourceType: "direct",
    sourceId: src,
    title,
    src,
    positionMs: 0,
    paused: false,
    startedAt: Date.now(),
  };

  videoStates.set(guildId, state);
  console.log(`[Activity] Vídeo directo en guild ${guildId}: ${title}`);
  broadcast(guildId, serializeVideo(state));
}

/** Quita un elemento de la cola y lo reproduce. */
function playQueueItem(guildId: string, queueId: string): boolean {
  const items = videoQueues.get(guildId);
  if (!items) return false;

  const index = items.findIndex((item) => item.id === queueId);
  if (index < 0) return false;

  const [item] = items.splice(index, 1);
  if (items.length === 0) videoQueues.delete(guildId);
  broadcastQueue(guildId);

  if (item.sourceType === "youtube" && item.videoId) {
    playYoutubeVideo(guildId, item.videoId, item.mode);
  } else {
    playDirectVideo(guildId, item.src, item.title);
  }

  return true;
}

/** Pasa al primer vídeo de la cola. `false` si la cola está vacía. */
function advanceQueue(guildId: string): boolean {
  const first = videoQueues.get(guildId)?.[0];
  return first ? playQueueItem(guildId, first.id) : false;
}

function handleVideoMessage(guildId: string, ws: WebSocket, message: ClientMessage): void {
  const type = message.type;

  // ── Cola de vídeos ──
  if (type === "queueAdd") {
    const sourceType: "youtube" | "direct" =
      message.sourceType === "direct" ? "direct" : "youtube";
    const raw = String(message.url ?? message.src ?? "").trim();

    if (!raw) {
      sendJson(ws, { type: "queueError", message: "Pega una URL." });
      return;
    }

    const items = videoQueues.get(guildId) ?? [];
    if (items.length >= MAX_QUEUE_ITEMS) {
      sendJson(ws, {
        type: "queueError",
        message: `La cola está llena (máximo ${MAX_QUEUE_ITEMS} vídeos).`,
      });
      return;
    }

    let item: QueueItem;

    if (sourceType === "youtube") {
      const videoId = extractYoutubeId(raw);
      if (!videoId || !isValidYoutubeId(videoId)) {
        sendJson(ws, {
          type: "queueError",
          message: "No reconozco una URL/ID de YouTube.",
        });
        return;
      }

      const requested = String(message.title ?? "").trim().slice(0, 200);
      item = {
        id: newQueueId(),
        sourceType: "youtube",
        videoId,
        src: youtubeExternalUrl(videoId),
        title:
          requested ||
          youtubeTitleCache.get(videoId) ||
          `YouTube · ${videoId}`,
        mode: message.playMode === "download" ? "download" : "stream",
      };
    } else {
      if (!isDirectVideoUrl(raw)) {
        sendJson(ws, {
          type: "queueError",
          message: "Necesito una URL directa a MP4/WebM (https://…).",
        });
        return;
      }

      const requested = String(message.title ?? "").trim().slice(0, 200);
      item = {
        id: newQueueId(),
        sourceType: "direct",
        src: raw,
        title: requested || titleFromUrl(raw),
        mode: "stream",
      };
    }

    items.push(item);
    videoQueues.set(guildId, items);
    console.log(`[Activity] Cola en guild ${guildId}: + ${item.title} (${items.length})`);
    broadcastQueue(guildId);

    // El título real llega después; mientras tanto se muestra el ID.
    if (item.sourceType === "youtube" && item.videoId && !youtubeTitleCache.has(item.videoId)) {
      const videoId = item.videoId;
      void fetchYoutubeTitle(videoId).then((title) => {
        if (!title) return;
        const target = videoQueues.get(guildId)?.find((entry) => entry.id === item.id);
        if (!target) return;
        target.title = title;
        broadcastQueue(guildId);
      });
    }

    // Si no hay nada reproduciéndose, el primer vídeo de la cola empieza solo.
    if (!videoStates.has(guildId)) {
      playQueueItem(guildId, item.id);
    }
    return;
  }

  if (type === "queueRemove") {
    const queueId = String(message.queueId ?? "");
    const items = videoQueues.get(guildId);
    if (!items) return;

    const index = items.findIndex((item) => item.id === queueId);
    if (index < 0) return;

    items.splice(index, 1);
    if (items.length === 0) videoQueues.delete(guildId);
    broadcastQueue(guildId);
    return;
  }

  if (type === "queuePlay") {
    const queueId = String(message.queueId ?? "");
    if (!playQueueItem(guildId, queueId)) {
      sendJson(ws, {
        type: "queueError",
        message: "Ese vídeo ya no está en la cola.",
      });
    }
    return;
  }

  if (type === "queueClear") {
    videoQueues.delete(guildId);
    broadcastQueue(guildId);
    return;
  }

  // ── Fallback de códec: no reintenta el mismo archivo; prueba siguiente. ──
  if (type === "videoCodecFailed") {
    const current = videoStates.get(guildId);
    const videoId = String(message.videoId ?? current?.youtubeId ?? current?.sourceId ?? "");
    const failedCodec = normalizeCodec(
      message.codec ?? current?.codec ?? current?.requestedCodec ?? "unknown"
    );

    // Solo YouTube. Los vídeos directos no usan fallback de códec.
    if (!current || current.sourceType !== "youtube" || !isValidYoutubeId(videoId)) {
      return;
    }

    const route =
      message.route ??
      (current.stream
        ? "stream"
        : current.src.startsWith("/yt/")
          ? "download"
          : "mem");
    const requestedCodec = current.requestedCodec ?? current.codec ?? failedCodec;

    // Part 8: `failed`.
    logCodecAttempt({
      guildId,
      videoId,
      requestedCodec,
      actualCodec: failedCodec,
      route,
      result: "failed",
    });

    // Marca este códec como fallido para este guild, TTL 30 min.
    markGuildCodecFailed(guildId, failedCodec);

    const ordered = orderedCodecsForGuild(guildId);
    const nextCodec = ordered.find(
      (codec) =>
        codec !== failedCodec &&
        !isGuildCodecFailed(guildId, codec)
    );

    if (!nextCodec) {
      // Si ya no quedan códecs: `videoError` + "Abrir en YouTube".
      videoStates.delete(guildId);
      detachYoutube(guildId);
      broadcast(guildId, {
        type: "videoError",
        message: NO_CODEC_TEXT,
        externalUrl: current.externalUrl ?? youtubeExternalUrl(videoId),
      });
      return;
    }

    const externalUrl = current.externalUrl ?? youtubeExternalUrl(videoId);

    // `preparing` no cambia la lógica de reproducción; permite retry visible.
    current.preparing = true;
    current.progress = 0;
    current.preparingLabel = `Probando códec ${nextCodec}…`;
    current.codec = nextCodec;
    current.requestedCodec = nextCodec;
    current.src = "";
    current.memSrc = undefined;
    current.positionMs = 0;
    current.startedAt = Date.now();
    broadcast(guildId, serializeVideo(current));

    if (route === "download") {
      // `/yt` (Calidad): misma ruta, siguiente códec, clave de caché distinta.
      const nextOrdered = [
        nextCodec,
        ...ordered.filter((c) => c !== nextCodec && !isGuildCodecFailed(guildId, c)),
      ];

      current.src = `/yt/${videoId}`;
      current.stream = false;
      current.externalUrl = externalUrl;
      detachYoutube(guildId);
      attachYoutube(guildId, videoId, nextOrdered);
      return;
    }

    // `/yt-mem` + `/yt-stream` (Rápido): `startYoutubeFast`, siguiente códec.
    const nextOrdered = [
      nextCodec,
      ...ordered.filter((c) => c !== nextCodec && !isGuildCodecFailed(guildId, c)),
    ];
    void startYoutubeFast(guildId, videoId, nextOrdered);
    return;
  }

  if (type === "videoPlay") {
    const sourceType = message.sourceType;

    if (sourceType !== "youtube" && sourceType !== "direct") {
      sendJson(ws, { type: "videoError", message: "Tipo de vídeo no válido." });
      return;
    }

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

      playYoutubeVideo(
        guildId,
        videoId,
        message.playMode === "download" ? "download" : "stream"
      );
      return;
    }

    // ── Vídeo directo: URL MP4/WebM servida por el servidor o por un CDN. ──
    detachYoutube(guildId);
    const src = String(message.src ?? message.url ?? "").trim();

    if (!isDirectVideoUrl(src)) {
      sendJson(ws, { type: "videoError", message: "URL directa no válida." });
      return;
    }

    const title = String(message.title ?? "").trim() || titleFromUrl(src);
    playDirectVideo(guildId, src, title);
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

  // ── Skip: corta el vídeo actual y pone el siguiente de la cola. ──
  if (type === "videoSkip") {
    const current = videoStates.get(guildId);
    if (!current) return;

    // Sin elementos en cola no hay a dónde saltar (el botón ni se muestra).
    if (!videoQueues.get(guildId)?.length) return;

    // Corta la descarga/flujo de YouTube antes de cambiar de fuente.
    if (current.sourceType === "youtube") detachYoutube(guildId);

    if (advanceQueue(guildId)) {
      console.log(`[Activity] Skip en guild ${guildId}: siguiente de la cola`);
    }
    return;
  }

  if (type === "videoEnded") {
    const current = videoStates.get(guildId);
    if (!current) return;

    // Ignora los "ended" duplicados que mandan otros clientes ya avanzados.
    if (message.sourceId !== current.sourceId) {
      return;
    }

    // Si hay cola, pasa al siguiente; si no, el vídeo termina.
    if (advanceQueue(guildId)) {
      console.log(`[Activity] Siguiente de la cola en guild ${guildId}`);
      return;
    }

    videoStates.delete(guildId);
    console.log(`[Activity] Fin en guild ${guildId}`);
    broadcast(guildId, { type: "videoStop" });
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

  // Avisos de configuración de seguridad (sin imprimir secretos).
  if (!(process.env.DISCORD_CLIENT_SECRET ?? "").trim()) {
    console.warn(
      "[Activity] Falta DISCORD_CLIENT_SECRET. La Activity no podrá crear sesiones " +
        "(el resto del bot sigue funcionando). Añádelo en .env."
    );
  }
  if (!(process.env.ACTIVITY_SESSION_SECRET ?? "").trim()) {
    console.warn(
      "[Activity] ACTIVITY_SESSION_SECRET no está definido. Recomendado: un secreto " +
        "de 32+ caracteres para que las sesiones sobrevivan a reinicios."
    );
  }
  if (!(process.env.CLIENT_ID ?? "").trim()) {
    console.warn("[Activity] Falta CLIENT_ID. La Activity no podrá verificar sesiones.");
  }

  // Secreto de este arranque: ffmpeg lo manda en /yt-raw y el túnel no puede
  // reutilizarlo porque no lo conoce. Cambia al reiniciar el bot.
  internalRequestToken = crypto.randomBytes(24).toString("hex");
  setInternalAuthToken(internalRequestToken);

  try {
    const app = express();
    app.disable("x-powered-by");

    // Cabeceras defensivas. `no-referrer` evita que un token de la URL se
    // escape por el Referer si el vídeo enlaza a otro sitio.
    app.use((_req, res, next) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      next();
    });

    // Solo para /api/session: cuerpo pequeño y JSON.
    app.use(express.json({ limit: "8kb" }));

    // ─────────────────────────────────────────
    // AUTENTICACIÓN
    // ─────────────────────────────────────────

    const sessionLimiter = new SlidingWindowRateLimiter(10, 60_000);
    const globalSessionLimiter = new SlidingWindowRateLimiter(120, 60_000);
    const apiLimiter = new SlidingWindowRateLimiter(120, 60_000);
    const mediaTokenLimiter = new SlidingWindowRateLimiter(30, 60_000);

    function headerToken(req: Request, name: string): string | null {
      const value = req.headers[name.toLowerCase()];
      if (typeof value === "string" && value.trim()) return value.trim();
      return null;
    }

    function bearerToken(req: Request): string | null {
      const header = headerToken(req, "authorization");
      if (!header) return null;
      const match = /^Bearer\s+(.+)$/i.exec(header);
      return match ? match[1].trim() : null;
    }

    function queryToken(req: Request, name: string): string | null {
      const value = req.query[name];
      return typeof value === "string" && value ? value : null;
    }

    function sessionFromRequest(req: Request): ActivitySession | null {
      const token =
        bearerToken(req) ??
        headerToken(req, "x-aiko-session") ??
        queryToken(req, "session");

      return verifyActivityToken(token, "session");
    }

    function mediaFromRequest(req: Request): ActivitySession | null {
      const mediaToken =
        queryToken(req, "token") ?? headerToken(req, "x-aiko-media");
      const fromMedia = verifyActivityToken(mediaToken, "media");
      if (fromMedia) return fromMedia;

      // El cliente también puede usar la sesión por cabecera (nunca en URL).
      return verifyActivityToken(bearerToken(req), "session");
    }

    function requireSession(req: Request, res: ExpressResponse, next: NextFunction): void {
      const session = sessionFromRequest(req);

      if (!session) {
        res.status(401).json({ error: "unauthorized" });
        return;
      }

      if (!apiLimiter.take(session.userId)) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }

      res.locals.session = session;
      next();
    }

    function requireMedia(req: Request, res: ExpressResponse, next: NextFunction): void {
      const session = mediaFromRequest(req);

      if (!session) {
        // No se registra la URL: puede contener el token.
        res.status(401).json({ error: "unauthorized" });
        return;
      }

      res.locals.session = session;
      next();
    }

    function requireInternal(req: Request, res: ExpressResponse, next: NextFunction): void {
      const provided = queryToken(req, "itok") ?? "";
      if (!internalRequestToken || !safeEqual(provided, internalRequestToken)) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      next();
    }

    // Canjea el code OAuth2 + verifica la instancia. Público (lo llama el
    // frontend), pero limitado y sin filtrar detalles internos.
    app.post("/api/session", async (req, res) => {
      const body = (req.body ?? {}) as { code?: unknown; instanceId?: unknown };
      const code = typeof body.code === "string" ? body.code : "";
      const instanceId =
        typeof body.instanceId === "string" ? body.instanceId.trim().slice(0, 200) : "";

      if (!globalSessionLimiter.take("global") || !sessionLimiter.take(instanceId || "missing")) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }

      try {
        const { session, token, expiresAt } = await createActivitySession(code, instanceId);
        res.setHeader("Cache-Control", "no-store");
        res.json({
          token,
          expiresAt,
          guildId: session.guildId,
          userId: session.userId,
        });
      } catch (err) {
        const authError = err instanceof ActivityAuthError ? err : null;
        const status = authError?.status ?? 500;
        const message =
          status >= 500
            ? "No se pudo iniciar la sesión."
            : authError?.message ?? "No se pudo iniciar la sesión.";

        if (!authError) {
          console.warn("[Activity] Error inesperado creando sesión:", err);
        }

        res.status(status).json({ error: "session_failed", message });
      }
    });

    // Token corto para <video src>, que no admite cabeceras.
    app.post("/api/media-token", requireSession, (_req, res) => {
      const session = res.locals.session as ActivitySession;

      if (!mediaTokenLimiter.take(session.userId)) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }

      const issued = issueMediaToken(session);
      res.setHeader("Cache-Control", "no-store");
      res.json(issued);
    });

    // ── YouTube: MP4 ya descargado y mezclado en local (con Range) ──
    app.get("/yt/:videoId", requireMedia, (req, res) => {
      const videoId = String(req.params.videoId ?? "");

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      // `codec` forma parte de la clave; no se sirve archivo viejo.
      const codecParam = typeof req.query.codec === "string" ? req.query.codec : undefined;
      const file = youtubeFile(videoId, codecParam);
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
    app.get("/api/youtube/:videoId", requireSession, (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.json({ job: youtubeStatus(String(req.params.videoId ?? "")) });
    });

    // ── YouTube rápido: MP4 completo en RAM (con Range) ────────────────
    app.get("/yt-mem/:videoId", requireMedia, async (req, res) => {
      const videoId = String(req.params.videoId ?? "");

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      // `codec` forma parte de la clave; no se sirve buffer de otro códec.
      const codecParam = typeof req.query.codec === "string" ? req.query.codec : undefined;
      let buffered: BufferedYoutube | null;
      try {
        buffered = await getBufferedYoutube(
          videoId,
          `http://127.0.0.1:${port}`,
          undefined,
          codecParam
        );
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
      const etag = `"${videoId}-${buffered.requestedCodec ?? buffered.codec}-${size}"`;

      res.socket?.setNoDelay(true);
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("ETag", etag);
      // Cacheable mientras el buffer viva: repeticiones y varios usuarios
      // evitan volver a pedir el mismo MP4 al servidor.
      res.setHeader("Cache-Control", "private, max-age=3600, immutable");

      if (!range && String(req.headers["if-none-match"] ?? "") === etag) {
        res.status(304);
        res.end();
        return;
      }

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
    app.get("/yt-raw/:videoId/:kind", requireInternal, async (req, res) => {
      const videoId = String(req.params.videoId ?? "");
      const kind = req.params.kind === "a" ? "audio" : "video";

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      const codecParam =
        typeof req.query.codec === "string" ? req.query.codec : undefined;

      let sources: StreamSources;
      try {
        sources = await resolveStreamSources(videoId, codecParam);
      } catch (err) {
        if (!res.headersSent) {
          res.status(502).json({ error: "source_failed", message: (err as Error).message });
        }
        return;
      }

      const pickTarget = (
        value: StreamSources
      ): { target: string | null; size: number } => ({
        target: kind === "audio" ? value.audioUrl : value.videoUrl,
        size: kind === "audio" ? value.audioSize : value.videoSize,
      });

      let { target, size } = pickTarget(sources);

      if (!target) {
        res.status(404).json({ error: "not_available" });
        return;
      }

      const rewriteRange = (raw: string | undefined, total: number): string | undefined => {
        if (!raw || total <= 0) return raw;
        const suffix = /^bytes=-(\d+)$/.exec(raw.trim());
        if (!suffix) return raw;
        const wanted = Math.min(Number(suffix[1]), total);
        return `bytes=${total - wanted}-${total - 1}`;
      };

      let range = rewriteRange(req.headers.range, size);

      const controller = new AbortController();
      res.on("close", () => controller.abort());

      // YouTube exige las mismas cabeceras que usa yt-dlp para descargar el
      // formato. Sin ellas (o con una URL caducada) googlevideo responde 403.
      const openUpstream = (
        value: StreamSources,
        targetUrl: string,
        rangeHeader: string | undefined
      ): Promise<Response> => {
        const headers: Record<string, string> = {
          ...YOUTUBE_DEFAULT_HEADERS,
          ...(value.headers ?? {}),
        };
        if (rangeHeader) headers.Range = rangeHeader;
        return fetch(targetUrl, { headers, signal: controller.signal });
      };

      try {
        let upstream = await openUpstream(sources, target, range);

        const transient = (status: number): boolean =>
          status === 401 || status === 403 || status === 410;
        const discard = async (): Promise<void> => {
          try { await upstream.body?.cancel(); } catch { /* ignorar */ }
        };

        // YouTube tarda ~1 s en validar una URL recién firmada: el primer
        // intento suele responder 403 y el mismo URL funciona poco después.
        // Reintentar la MISMA URL evita lanzar otro yt-dlp (y otro 403).
        for (let attempt = 0; attempt < 2 && transient(upstream.status); attempt += 1) {
          await discard();
          await new Promise((resolve) => setTimeout(resolve, 900));
          upstream = await openUpstream(sources, target, range);
        }

        // Sigue fallando: la URL cacheada ya no vale. Se resuelve de nuevo,
        // se deja pasar la ventana de propagación y se reintenta una vez.
        if (transient(upstream.status)) {
          const status = upstream.status;
          await discard();

          console.warn(
            `[Activity] /yt-raw ${videoId} ${kind} ${status}; resolviendo fuentes de nuevo`
          );
          invalidateStreamSources(videoId);
          await new Promise((resolve) => setTimeout(resolve, 500));

          const fresh = await resolveStreamSources(videoId, codecParam);
          const freshTarget = pickTarget(fresh);
          if (!freshTarget.target) {
            res.status(404).json({ error: "not_available" });
            return;
          }

          sources = fresh;
          target = freshTarget.target;
          size = freshTarget.size;
          range = rewriteRange(req.headers.range, size);
          await new Promise((resolve) => setTimeout(resolve, 800));
          upstream = await openUpstream(sources, target, range);
        }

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
    app.get("/yt-stream/:videoId", requireMedia, async (req, res) => {
      const videoId = String(req.params.videoId ?? "");

      if (!isValidYoutubeId(videoId)) {
        res.status(400).json({ error: "bad_id" });
        return;
      }

      const start = Number(req.query.t ?? 0);
      const startSeconds = Number.isFinite(start) && start > 0 ? start : 0;
      const codecParam = typeof req.query.codec === "string" ? req.query.codec : undefined;

      let sources;
      try {
        sources = await resolveStreamSources(videoId, codecParam);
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

        res.socket?.setNoDelay(true);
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
          logCodecAttempt({
            guildId: "unknown",
            videoId,
            requestedCodec: sources.requestedCodec ?? sources.codec,
            actualCodec: sources.codec,
            route: "stream",
            result: "failed",
          });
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
        logCodecAttempt({
          guildId: "unknown",
          videoId,
          requestedCodec: sources.requestedCodec ?? sources.codec,
          actualCodec: sources.codec,
          route: "stream",
          result: code === 0 ? "ok" : "failed",
        });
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
      // Mínimo informativo: no revela guilds, sesiones ni conteos.
      res.json({ ok: true });
    });

    // Cuerpo malformado o demasiado grande: 400 sin stacktrace.
    app.use(
      (err: { type?: string; status?: number }, _req: Request, res: ExpressResponse, next: NextFunction) => {
        if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") {
          res.status(400).json({ error: "bad_request" });
          return;
        }
        if (err?.status === 413) {
          res.status(413).json({ error: "payload_too_large" });
          return;
        }
        next(err);
      }
    );

    const server = http.createServer(app);
    // Mantener viva la conexión entre peticiones de vídeo (Discord/Electron
    // reutiliza la conexión) y evitar el timeout por defecto de 5 s.
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    const wss = new WebSocketServer({
      server,
      path: "/ws",
      // Los mensajes son pequeños JSON; corta lo que intente inflar memoria.
      maxPayload: 16 * 1024,
      perMessageDeflate: false,
    });

    wss.on("connection", (ws, req) => {
      let wsSession: ActivitySession | null = null;

      try {
        const url = new URL(req.url ?? "/ws", "http://localhost");
        wsSession = verifyActivityToken(url.searchParams.get("session"), "session");
      } catch {
        wsSession = null;
      }

      if (!wsSession) {
        ws.close(4001, "unauthorized");
        return;
      }

      const session = wsSession;
      const guildId = session.guildId; // del token firmado, no del cliente
      (ws as WebSocket & { sessionExpiry?: number }).sessionExpiry = session.expiresAt;

      // Frecuencia: ningún usuario honesto necesita más. Si se pasa, cierra.
      const messageLimiter = new SlidingWindowRateLimiter(30, 10_000);
      let invalidCount = 0;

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

      sendJson(ws, publicQueuePayload(guildId));

      (ws as WebSocket & { isAlive?: boolean }).isAlive = true;

      ws.on("pong", () => {
        (ws as WebSocket & { isAlive?: boolean }).isAlive = true;
      });

      ws.on("message", (raw) => {
        // Nunca registrar `raw`: puede contener URLs con tokens.

        // Si la sesión caducó con la conexión abierta, cierra para que el
        // cliente renueve contra Discord en la reconexión.
        if (Date.now() > session.expiresAt) {
          ws.close(4001, "session expired");
          return;
        }

        let parsed: unknown;

        try {
          parsed = JSON.parse(String(raw));
        } catch {
          invalidCount += 1;
          if (invalidCount >= 10) ws.close(4008, "too many invalid messages");
          return;
        }

        if (!messageLimiter.take(session.userId)) {
          ws.close(4009, "rate limited");
          return;
        }

        const message = sanitizeClientMessage(parsed);
        if (!message) {
          invalidCount += 1;
          if (invalidCount >= 20) ws.close(4008, "too many invalid messages");
          return;
        }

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

    // Ping periódico para detectar conexiones muertas + sesiones caducadas.
    heartbeat = setInterval(() => {
      const now = Date.now();
      for (const sockets of clients.values()) {
        for (const ws of sockets) {
          const extended = ws as WebSocket & { isAlive?: boolean; sessionExpiry?: number };

          if (extended.sessionExpiry !== undefined && extended.sessionExpiry < now) {
            ws.close(4001, "session expired");
            continue;
          }

          const alive = extended.isAlive;
          if (alive === false) {
            ws.terminate();
            continue;
          }
          extended.isAlive = false;
          try { ws.ping(); } catch { /* ignorar */ }
        }
      }
    }, 30_000);
    heartbeat.unref?.();

    // Re-sincroniza la posición cada 5 s para corregir deriva entre clientes.
    // En streaming puro no se hace: recargar el flujo cada pocos segundos
    // cortaría el vídeo. Pero si ya hay MP4 en RAM (`memSrc`), los clientes
    // que lo usan sí se sincronizan (ajustan con playbackRate/seek); los que
    // siguen viendo el flujo ignoran el mensaje sin recargar.
    videoSync = setInterval(() => {
      for (const [guildId, state] of videoStates) {
        if (state.paused) continue;
        if (state.stream && !state.memSrc) continue;
        if ((clients.get(guildId)?.size ?? 0) === 0) continue;
        broadcast(guildId, serializeVideo(state));
      }
    }, 5_000);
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

    // Solo loopback: el túnel (Tailscale Funnel/cloudflared) habla con el
    // proceso local, no hace falta exponer el puerto a la red.
    server.listen(port, "127.0.0.1", () => {
      started = true;
      console.log(`[Activity] Servidor escuchando en 127.0.0.1:${port} (solo loopback)`);
      console.log(`[Activity] WebSocket autenticado en ws://localhost:${port}/ws`);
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
    videoQueues.clear();
    youtubeTitleCache.clear();
    internalRequestToken = "";
    setInternalAuthToken("");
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

