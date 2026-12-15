import { DiscordSDK } from "@discord/embedded-app-sdk";
import "./style.css";
import {
  YouTubePlayer,
  extractYoutubeId,
  youtubeEmbedSrc,
  ytErrorMessage,
} from "./youtube-player";
import { applyUrlMappings } from "./discord-patches";

// ─────────────────────────────────────────────
// TIPOS
// ─────────────────────────────────────────────

interface VideoStatePayload {
  type: "video";
  sourceType?: "direct" | "youtube";
  /** ID de YouTube o URL del vídeo directo. */
  sourceId?: string;
  /** Título visible. */
  title?: string;
  /** YouTube: ID del vídeo. */
  youtubeId?: string | null;
  src: string;
  positionMs: number;
  paused: boolean;
  preparing?: boolean;
  progress?: number;
  preparingLabel?: string | null;
  durationMs?: number;
  externalUrl?: string | null;
  stream?: boolean;
  seekSeq?: number;
  /** Códec que el servidor dice haber enviado. */
  codec?: string | null;
  requestedCodec?: string | null;
  /** YouTube streaming: MP4 en RAM ya listo para clientes que entran después. */
  memSrc?: string | null;
  serverNow: number;
}

type ServerMessage =
  | { type: "show"; gif?: string; title?: string }
  | { type: "hide" }
  | VideoStatePayload
  | { type: "videoStop" }
  | { type: "videoError"; message?: string; externalUrl?: string | null }
  | { type: "queue"; items?: QueueItemPayload[] }
  | { type: "queueError"; message?: string };

interface QueueItemPayload {
  id: string;
  sourceType: "youtube" | "direct";
  videoId?: string | null;
  title: string;
  mode?: "stream" | "download";
}

// ─────────────────────────────────────────────
// ELEMENTOS
// ─────────────────────────────────────────────

function el<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Falta el elemento ${selector}`);
  return node;
}

const gifEl = el<HTMLImageElement>("#gif");
const gifToast = el<HTMLDivElement>("#gif-toast");
const gifToastImg = el<HTMLImageElement>("#gif-toast-img");
const gifToastFull = el<HTMLButtonElement>("#gif-toast-full");
const gifToastClose = el<HTMLButtonElement>("#gif-toast-close");

const statusEl = el<HTMLParagraphElement>("#status");

const videoEl = el<HTMLVideoElement>("#video");
const ytEl = el<HTMLIFrameElement>("#yt-player");
const playerEl = el<HTMLElement>("#player");
const playerTitleEl = el<HTMLDivElement>("#player-title");
const closeVideoBtn = el<HTMLButtonElement>("#btn-close-video");
const openYoutubeBtn = el<HTMLButtonElement>("#btn-open-youtube");
const playPauseBtn = el<HTMLButtonElement>("#btn-playpause");
const seekEl = el<HTMLInputElement>("#seek");
const timeCurrentEl = el<HTMLSpanElement>("#time-current");
const timeDurationEl = el<HTMLSpanElement>("#time-duration");
const muteBtn = el<HTMLButtonElement>("#btn-mute");
const volumeEl = el<HTMLInputElement>("#volume");
const fullscreenBtn = el<HTMLButtonElement>("#btn-fullscreen");

// Menú
const srcYoutubeBtn = el<HTMLButtonElement>("#src-youtube");
const srcDirectBtn = el<HTMLButtonElement>("#src-direct");
const modeStreamBtn = el<HTMLButtonElement>("#mode-stream");
const modeDownloadBtn = el<HTMLButtonElement>("#mode-download");
const modeIframeBtn = el<HTMLButtonElement>("#mode-iframe");
const videoModeEl = el<HTMLDivElement>("#video-mode");
const videoUrlEl = el<HTMLInputElement>("#video-url");
const videoUrlLabelEl = el<HTMLLabelElement>("#video-url-label");
const openVideoBtn = el<HTMLButtonElement>("#btn-open-video");
const queueAddBtn = el<HTMLButtonElement>("#btn-queue-add");
const queueClearBtn = el<HTMLButtonElement>("#btn-queue-clear");
const queueListEl = el<HTMLOListElement>("#queue-list");
const queueCountEl = el<HTMLSpanElement>("#queue-count");
const queueEmptyEl = el<HTMLParagraphElement>("#queue-empty");
const videoHintEl = el<HTMLParagraphElement>("#video-hint");
const videoErrorEl = el<HTMLParagraphElement>("#video-error");

// Cola rápida sobre el vídeo (sin salir de la reproducción).
const quickQueueBtn = el<HTMLButtonElement>("#btn-quick-queue");
const quickQueueEl = el<HTMLDivElement>("#quick-queue");
const quickQueueBadgeEl = el<HTMLSpanElement>("#quick-queue-badge");
const quickQueueCountEl = el<HTMLSpanElement>("#quick-queue-count");
const quickQueueUrlEl = el<HTMLInputElement>("#quick-queue-url");
const quickQueueAddBtn = el<HTMLButtonElement>("#quick-queue-add");
const quickQueueMsgEl = el<HTMLParagraphElement>("#quick-queue-msg");
const skipVideoBtn = el<HTMLButtonElement>("#btn-skip-video");

const autoplayOverlay = el<HTMLDivElement>("#autoplay-overlay");
const startBtn = el<HTMLButtonElement>("#btn-start");
const preparingOverlay = el<HTMLDivElement>("#preparing-overlay");
const preparingFill = el<HTMLDivElement>("#preparing-fill");
const preparingText = el<HTMLParagraphElement>("#preparing-text");

// ─────────────────────────────────────────────
// ESTADO
// ─────────────────────────────────────────────

const DEFAULT_GIF = "/ardilla.gif";
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;

let playerActive = false;
let gifActive = false;
let gifFull = false;
let currentGifPath = DEFAULT_GIF;

let currentVideo: { sourceId: string } | null = null;
let lastVideoState: VideoStatePayload | null = null;
let pendingSeekSeconds: number | null = null;
let seeking = false;

// Streaming de YouTube: ffmpeg puede reiniciar los timestamps a 0 al
// arrancar desde `?t=`, así que guardamos el desfase para mostrar el
// tiempo absoluto y poder seekear.
let streamOffset = 0;
let streamPendingStart = 0;
let streamSeekSeq = -1;
let streamRetries = 0;
/** Reintentos por token caducado/sin token en rutas propias. */
let mediaRetryCount = 0;
let codecFailedAttempt: string | null = null;
// Reintento único de la MISMA fuente antes de cambiar de códec: un 403
// transitorio de YouTube se recupera sin descargar otro formato.
let sameSourceRetryKey: string | null = null;

// Un cliente puede entrar cuando el vídeo ya está en streaming pero el MP4
// en RAM ya está listo (`memSrc`). Entonces usa el MP4 (Range/seek nativo)
// sin obligar a los que ya están viendo el flujo a recargar.
let usingMem = false;
let memSrcInUse = "";

// Vigilante de atascos del flujo de YouTube (`/yt-stream`). Si el vídeo deja
// de avanzar sin dar error, se recarga desde la última posición. No afecta
// al vídeo directo ni al MP4 en RAM.
const STREAM_STALL_MS = 10_000;
const STREAM_HEALTHY_MS = 20_000;
const STREAM_MAX_STALL_RETRIES = 3;
let streamStallTimer: number | null = null;
let streamStallRetries = 0;
let streamHealthySince = 0;
let lastStreamProgressTime = -1;

// Momento local (performance.now) en que se recibió el último estado. Evita
// depender del reloj de cada usuario para calcular la posición de sync.
let lastVideoStateAt = 0;

// Reproductor
type PlayerMode = "html5" | "youtube";
let playerMode: PlayerMode = "html5";

// Pestaña de menú y origen del vídeo
let videoSource: "youtube" | "direct" = "youtube";
let youtubeMode: "stream" | "download" | "iframe" = "stream";

// Cola de vídeos del guild (la manda el servidor).
let queueItems: QueueItemPayload[] = [];

let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let attempt = 0;

let discordSdk: DiscordSDK | null = null;
let currentYoutubeUrl: string | null = null;
let youtubePlayer: YouTubePlayer | null = null;
let ytPlaying = false;

// ─────────────────────────────────────────────
// UI BÁSICA
// ─────────────────────────────────────────────

function updateBodyModes(): void {
  document.body.classList.toggle("player-active", playerActive);
  document.body.classList.toggle("gif-full", gifFull);
}

function setPlayerMode(mode: PlayerMode): void {
  playerMode = mode;
  document.body.classList.toggle("youtube", mode === "youtube");
  if (mode === "youtube") {
    videoEl.pause();
  }
}

function setStatus(text: string, offline = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle("offline", offline);
}

function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";

  const total = Math.floor(totalSeconds);
  const s = total % 60;
  const m = Math.floor((total / 60) % 60);
  const h = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");

  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// ─────────────────────────────────────────────
// GIF
// ─────────────────────────────────────────────

function showGifToast(): void {
  gifToastImg.src = currentGifPath;
  gifToast.classList.remove("hidden");
}

function hideGifToast(): void {
  gifToast.classList.add("hidden");
  gifToastImg.removeAttribute("src");
}

/**
 * Llega la canción especial.
 * - Sin vídeo: GIF a pantalla completa.
 * - Con vídeo: aviso pequeño; el vídeo NO se interrumpe.
 */
function handleGifShow(gifPath?: string): void {
  currentGifPath = gifPath || DEFAULT_GIF;
  gifActive = true;

  if (playerActive) {
    gifFull = false;
    showGifToast();
  } else {
    gifFull = true;
    gifEl.src = currentGifPath;
  }

  updateBodyModes();
}

function handleGifHide(): void {
  gifActive = false;
  gifFull = false;
  gifEl.removeAttribute("src");
  hideGifToast();
  updateBodyModes();
}

gifEl.addEventListener("click", () => {
  // El usuario decide volver: no se interrumpe nada, solo se oculta el GIF.
  gifActive = false;
  gifFull = false;
  gifEl.removeAttribute("src");
  hideGifToast();
  updateBodyModes();
});

gifToastFull.addEventListener("click", () => {
  if (!gifActive) return;
  hideGifToast();
  gifFull = true;
  gifEl.src = currentGifPath;
  updateBodyModes();
});

gifToastClose.addEventListener("click", () => {
  hideGifToast();
  gifActive = false;
});

// ─────────────────────────────────────────────
// REPRODUCTOR
// ─────────────────────────────────────────────

function targetSeconds(state: VideoStatePayload): number {
  // `positionMs` viene calculado por el servidor en el momento de enviar.
  // Para no depender del reloj de cada usuario, contamos desde que el cliente
  // recibió el mensaje (performance.now), no desde `serverNow`.
  const elapsed = state.paused
    ? 0
    : state === lastVideoState && lastVideoStateAt > 0
      ? Math.max(0, performance.now() - lastVideoStateAt)
      : Math.max(0, Date.now() - state.serverNow);
  return (state.positionMs + elapsed) / 1000;
}

function isStream(): boolean {
  return Boolean(lastVideoState?.stream) && !usingMem;
}

/** Segundos del vídeo en la barra: en streaming suma el desfase de ffmpeg. */
function absoluteTime(): number {
  const current = videoEl.currentTime;
  if (!Number.isFinite(current)) return 0;
  return Math.max(0, current + (isStream() ? streamOffset : 0));
}

function streamSrc(videoId: string, startSeconds: number, codec?: string | null): string {
  const t = Math.max(0, Math.floor(startSeconds));
  const base = `/yt-stream/${encodeURIComponent(videoId)}?t=${t}`;
  const withCodec = codec ? `${base}&codec=${encodeURIComponent(codec)}` : base;
  return mediaUrl(withCodec);
}

/** Recarga el flujo de YouTube desde `position` (segundos absolutos). */
function reloadStream(position: number): void {
  if (!currentVideo || !lastVideoState?.stream) return;

  // El reintento lo controla el vigilante: no reiniciamos el contador aquí.
  clearStreamStallWatch();
  streamHealthySince = 0;

  streamPendingStart = Math.max(0, position);
  streamOffset = 0;
  videoEl.src = streamSrc(currentVideo.sourceId, streamPendingStart, lastVideoState?.codec);
  videoEl.load();

  if (!lastVideoState.paused) attemptPlay();
}

function clearStreamStallWatch(): void {
  if (streamStallTimer !== null) {
    window.clearTimeout(streamStallTimer);
    streamStallTimer = null;
  }
}

function resetStreamStallWatch(): void {
  clearStreamStallWatch();
  streamStallRetries = 0;
  streamHealthySince = 0;
  lastStreamProgressTime = -1;
}

/** El flujo avanza: cancela el vigilante y premia la reproducción estable. */
function noteStreamProgress(): void {
  if (!isStream()) return;

  const time = videoEl.currentTime;
  if (!Number.isFinite(time) || time === lastStreamProgressTime) return;

  lastStreamProgressTime = time;
  clearStreamStallWatch();

  const now = performance.now();
  if (streamHealthySince === 0) {
    streamHealthySince = now;
  } else if (now - streamHealthySince >= STREAM_HEALTHY_MS) {
    // 20 s seguidos avanzando: vuelve a permitir reintentos si hiciera falta.
    streamStallRetries = 0;
  }
}

function scheduleStreamStallWatch(): void {
  if (streamStallTimer !== null) return;
  if (!isStream() || !currentVideo || !lastVideoState) return;
  if (lastVideoState.paused || videoEl.paused || videoEl.ended) return;

  streamStallTimer = window.setTimeout(() => {
    streamStallTimer = null;

    if (!isStream() || !currentVideo || !lastVideoState) return;
    if (lastVideoState.paused || videoEl.paused || videoEl.ended || seeking) {
      return;
    }

    if (streamStallRetries >= STREAM_MAX_STALL_RETRIES) {
      console.warn("[Activity] Flujo de YouTube atascado: sin más reintentos.");
      return;
    }

    streamStallRetries += 1;
    streamHealthySince = 0;
    const position = absoluteTime();
    console.warn(
      `[Activity] Flujo atascado; reconectando en ${Math.floor(position)} s ` +
        `(${streamStallRetries}/${STREAM_MAX_STALL_RETRIES}).`
    );
    reloadStream(position);
  }, STREAM_STALL_MS);
}

function updatePlayPause(paused: boolean): void {
  playPauseBtn.textContent = paused ? "▶" : "⏸";
  playPauseBtn.setAttribute("aria-label", paused ? "Reproducir" : "Pausar");
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function updateMuteIcon(): void {
  const silent = videoEl.muted || videoEl.volume === 0;
  muteBtn.textContent = silent ? "🔇" : "🔊";
  muteBtn.setAttribute("aria-label", silent ? "Activar sonido" : "Silenciar");
}

function showAutoplay(): void {
  autoplayOverlay.classList.remove("hidden");
}

function hideAutoplay(): void {
  autoplayOverlay.classList.add("hidden");
}

function showPreparing(progress: number, label = "Cargando vídeo…"): void {
  const value = Math.max(0, Math.min(100, Math.round(progress)));
  preparingOverlay.classList.remove("hidden");
  preparingFill.style.width = `${value}%`;
  preparingText.textContent =
    value >= 96 ? "Mezclando audio y vídeo…" : `${label} ${value} %`;
}

function hidePreparing(): void {
  preparingOverlay.classList.add("hidden");
}

function attemptPlay(): void {
  videoEl
    .play()
    .then(() => hideAutoplay())
    .catch((err: unknown) => {
      // Discord puede rechazar play() sin gesto de usuario: se registra y se
      // ofrece el botón de reproducción manual.
      console.error("[attemptPlay] play() rejected", {
        name: err instanceof Error ? err.name : undefined,
        message: err instanceof Error ? err.message : String(err),
      });

      if (lastVideoState && !lastVideoState.paused) showAutoplay();
    });
}

function updateDuration(): void {
  const known =
    lastVideoState?.durationMs && lastVideoState.durationMs > 0
      ? lastVideoState.durationMs / 1000
      : 0;
  // En streaming el MP4 fragmentado suele tener duración desconocida
  // (Infinity): manda la duración que nos dio yt-dlp.
  const duration =
    lastVideoState && isStream()
      ? known
      : Number.isFinite(videoEl.duration) && videoEl.duration > 0
        ? videoEl.duration
        : known;

  if (duration > 0) {
    seekEl.max = String(duration);
    timeDurationEl.textContent = formatTime(duration);
  } else {
    seekEl.max = "0";
    timeDurationEl.textContent = "0:00";
  }
}

function syncCurrent(state: VideoStatePayload): void {
  if (isStream()) return;

  const target = targetSeconds(state);

  if (state.paused) {
    if (!videoEl.paused) videoEl.pause();
    videoEl.playbackRate = 1;
    if (videoEl.readyState >= 1 && Math.abs(videoEl.currentTime - target) > 1) {
      try { videoEl.currentTime = target; } catch { /* ignorar */ }
    }
    return;
  }

  if (videoEl.readyState >= 1) {
    const drift = target - videoEl.currentTime;

    if (Math.abs(drift) > 1.5) {
      // Deriva grande: un único salto (p. ej. alguien pausó mucho rato).
      try { videoEl.currentTime = target; } catch { /* ignorar */ }
      videoEl.playbackRate = 1;
    } else if (videoEl.readyState >= 2 && !videoEl.seeking) {
      // Deriva pequeña: se corrige suavemente con la velocidad de reproducción
      // (0.9–1.1) en vez de saltar y cortar el vídeo.
      if (drift > 0.35) {
        videoEl.playbackRate = Math.min(1.1, 1 + Math.min(0.1, drift * 0.06));
      } else if (drift < -0.35) {
        videoEl.playbackRate = Math.max(0.9, 1 + Math.max(-0.1, drift * 0.06));
      } else {
        videoEl.playbackRate = 1;
      }
    }
  }

  if (videoEl.paused) attemptPlay();
}

function isYoutubeEmbedSrc(src: string): boolean {
  if (!src) return false;
  // `/.proxy/youtube/embed/ID`, `/.proxy/youtube-nocookie/embed/ID`
  if (/^\/\.proxy\/youtube(-nocookie)?\/embed\//i.test(src)) return true;

  try {
    const url = new URL(src, location.origin);
    const host = url.hostname;
    const isYtHost =
      host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com");
    return isYtHost && /\/embed\//i.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Elige el reproductor por TIPO DE FUENTE:
 *   - `sourceType==='youtube'` + src de embed (`/.proxy/youtube/embed/...` o
 *     `youtube.com/embed/...`) → IFrame Player API (`setPlayerMode('youtube')`).
 *   - `sourceType==='direct'` y YouTube servido por el bot → `<video>`.
 */
function playerModeFor(state: VideoStatePayload): PlayerMode {
  if (state.sourceType !== "youtube") return "html5";
  return isYoutubeEmbedSrc(state.src) ? "youtube" : "html5";
}

function getYoutubePlayer(): YouTubePlayer {
  if (youtubePlayer) return youtubePlayer;

  youtubePlayer = new YouTubePlayer(ytEl, {
    onError: (code, message) => onYoutubeError(code, message),
    onAutoplayBlocked: () => {
      // Discord bloquea autoplay sin gesto; ofrecemos el botón de reproducir.
      showAutoplay();
    },
    onStateChange: (state) => {
      // 1 = PLAYING, 2 = PAUSED, 0 = ENDED
      ytPlaying = state === 1;
      updatePlayPause(!ytPlaying);
    },
  });

  return youtubePlayer;
}

function toggleYoutubePlayback(): void {
  const player = getYoutubePlayer();
  if (ytPlaying) {
    player.pause();
    ytPlaying = false;
  } else {
    player.play();
    ytPlaying = true;
  }
  updatePlayPause(!ytPlaying);
}

function onYoutubeError(code: number, message?: string): void {
  const text = message ?? ytErrorMessage(code);
  console.error("[YouTube] onError", { code, message: text });
  playerTitleEl.textContent = `YouTube · ${text}`;
  // 101, 150, 153 (y 100/2/5): ofrecemos salir fuera de Discord.
  openYoutubeBtn.classList.remove("hidden");
  hideAutoplay();
}

function applyVideoState(state: VideoStatePayload): void {
  lastVideoState = state;
  lastVideoStateAt = performance.now();
  const wasPlayer = playerActive;
  playerActive = true;

  // Si el GIF estaba a pantalla completa, pasa a aviso pequeño.
  if (!wasPlayer && gifActive) {
    gifFull = false;
    showGifToast();
  }

  updateBodyModes();

  const title = state.title ?? "Vídeo";
  playerTitleEl.textContent = title;

  const sourceType = state.sourceType ?? "direct";
  const isYoutube = sourceType === "youtube";

  if (isYoutube) {
    currentYoutubeUrl =
      state.externalUrl ??
      (state.youtubeId ? `https://www.youtube.com/watch?v=${state.youtubeId}` : null);
    openYoutubeBtn.classList.remove("hidden");
  } else {
    currentYoutubeUrl = null;
    openYoutubeBtn.classList.add("hidden");
  }

  // ── YouTube vía IFrame Player API (`/.proxy/youtube/embed/ID`). ──
  // El reproductor se elige por TIPO DE FUENTE: `sourceType==='youtube'` con
  // src de embed → iframe; vídeo directo → `<video>`.
  if (playerModeFor(state) === "youtube") {
    setPlayerMode("youtube");
    currentVideo = null;
    pendingSeekSeconds = null;
    seeking = false;
    hideAutoplay();
    hidePreparing();
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
    openYoutubeBtn.classList.remove("hidden");

    const id =
      extractYoutubeId(state.src) ??
      (state.youtubeId && /^[a-zA-Z0-9_-]{11}$/.test(state.youtubeId)
        ? state.youtubeId
        : null);

    if (id) {
      const startSeconds = Math.max(0, (state.positionMs || 0) / 1000);
      void getYoutubePlayer().load(id, startSeconds);
    }
    return;
  }

  // ── Vídeo directo o YouTube ya preparado. ──
  setPlayerMode("html5");
  if (youtubePlayer) {
    youtubePlayer.stop();
  }
  if (ytEl.src) ytEl.src = "";

  // YouTube aún se está descargando: no hay MP4 todavía. Se muestra el
  // progreso y NO se toca <video> (evita un 425 y un falso error).
  if (isYoutube && state.preparing) {
    if (currentVideo) {
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.load();
    }
    currentVideo = null;
    pendingSeekSeconds = null;
    seeking = false;
    usingMem = false;
    memSrcInUse = "";
    hideAutoplay();
    showPreparing(
      state.progress ?? 0,
      state.preparingLabel ?? "Cargando vídeo…"
    );
    updatePlayPause(true);
    return;
  }

  hidePreparing();

  const sourceId = state.sourceId ?? state.youtubeId ?? state.src;

  const isNew = !currentVideo || currentVideo.sourceId !== sourceId;

  // Vídeo nuevo: vuelve a permitir un reintento de la misma fuente.
  if (isNew) sameSourceRetryKey = null;

  // ── YouTube en streaming: cada posición es un flujo nuevo de ffmpeg.
  //    Se recarga solo al entrar o al hacer seek (seekSeq cambia). ──
  if (state.stream) {
    const seq = state.seekSeq ?? 0;
    const memSrc = state.memSrc ?? "";
    const seeked = seq !== streamSeekSeq;
    // Un cliente nuevo, un seek (que ya iba a recargar) o un cambio de códec
    // entran por el MP4 en RAM si está listo. Los que ya ven el flujo sin
    // seek NO se recargan: no se corta la reproducción.
    const shouldUseMem =
      Boolean(memSrc) &&
      memSrc !== memSrcInUse &&
      (isNew || seeked || usingMem);
    const needsReload = isNew || (!usingMem && seeked);

    currentVideo = { sourceId };

    if (shouldUseMem) {
      usingMem = true;
      memSrcInUse = memSrc;
      streamSeekSeq = seq;
      streamRetries = 0;
      streamOffset = 0;
      seeking = false;
      pendingSeekSeconds = targetSeconds(state);
      hideAutoplay();
      clearStreamStallWatch();
      videoEl.preload = "auto";
      videoEl.src = mediaUrl(memSrc);
      videoEl.load();
      updateDuration();
      updatePlayPause(state.paused);
      return;
    }

    if (needsReload) {
      usingMem = false;
      memSrcInUse = "";
      streamSeekSeq = seq;
      streamRetries = 0;
      resetStreamStallWatch();
      pendingSeekSeconds = null;
      seeking = false;
      streamPendingStart = Math.max(0, state.positionMs / 1000);
      streamOffset = 0;
      hideAutoplay();
      videoEl.preload = "auto";
      videoEl.src = streamSrc(sourceId, streamPendingStart, state.codec);
      videoEl.load();
    } else if (usingMem) {
      // Mismo MP4 en RAM: sigue los seeks/sync sin recargar el flujo.
      streamSeekSeq = seq;
      syncCurrent(state);
    } else if (state.paused) {
      if (!videoEl.paused) videoEl.pause();
    } else if (videoEl.paused) {
      attemptPlay();
    }

    updateDuration();
    updatePlayPause(state.paused);
    return;
  }

  usingMem = false;
  memSrcInUse = "";
  streamSeekSeq = -1;
  streamOffset = 0;
  streamRetries = 0;
  clearStreamStallWatch();
  // YouTube en MP4: precarga para evitar cortes al empezar. Los vídeos
  // directos usan `metadata` para no descargar de más.
  videoEl.preload = isYoutube ? "auto" : "metadata";

  if (isNew) {
    currentVideo = { sourceId };
    pendingSeekSeconds = targetSeconds(state);
    seeking = false;
    hideAutoplay();
    videoEl.src = mediaUrl(state.src);
    videoEl.load();
  } else if (!seeking) {
    syncCurrent(state);
  }

  updateDuration();
  updatePlayPause(state.paused);
}

function stopVideo(): void {
  currentVideo = null;
  lastVideoState = null;
  pendingSeekSeconds = null;
  seeking = false;
  streamOffset = 0;
  streamPendingStart = 0;
  streamSeekSeq = -1;
  streamRetries = 0;
  usingMem = false;
  memSrcInUse = "";
  resetStreamStallWatch();
  playerActive = false;

  hideAutoplay();
  hidePreparing();
  videoEl.pause();
  videoEl.removeAttribute("src");
  videoEl.load();
  if (youtubePlayer) {
    youtubePlayer.destroy();
    youtubePlayer = null;
  }
  ytPlaying = false;
  ytEl.src = "";
  setPlayerMode("html5");
  currentYoutubeUrl = null;
  openYoutubeBtn.classList.add("hidden");
  playerTitleEl.textContent = "";
  setQuickQueueOpen(false);

  if (gifActive) {
    gifFull = true;
    gifEl.src = currentGifPath;
  } else {
    gifFull = false;
  }

  updateBodyModes();
}

function togglePlay(): void {
  // En modo YouTube-iframe, reproducir/pausar va por la IFrame Player API.
  if (playerMode === "youtube") {
    toggleYoutubePlayback();
    return;
  }
  if (!currentVideo || playerMode !== "html5") return;

  // Si el flujo de YouTube se cortó, un clic lo recarga en la posición actual.
  if (isStream() && videoEl.error && lastVideoState) {
    send({ type: "videoResume" });
    reloadStream(targetSeconds(lastVideoState));
    return;
  }

  if (videoEl.paused) {
    send({ type: "videoResume" });
    attemptPlay();
  } else {
    videoEl.pause();
    send({ type: "videoPause" });
  }
}

// Eventos del elemento <video>
videoEl.addEventListener("loadstart", () => {
  codecFailedAttempt = null; // nuevo intento puede notificar videoCodecFailed una vez
  videoEl.playbackRate = 1;
});
videoEl.addEventListener("loadedmetadata", () => {
  mediaRetryCount = 0;
  // Streaming: ffmpeg arranca en ?t= y normalmente reinicia a 0; guarda el
  // desfase para que la barra y el tiempo muestren la posición real.
  if (isStream()) {
    const base = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    streamOffset = Math.max(0, streamPendingStart - base);
  }

  if (pendingSeekSeconds !== null) {
    const duration = videoEl.duration;
    let target = pendingSeekSeconds;

    if (Number.isFinite(duration) && duration > 0) {
      target = Math.min(target, Math.max(0, duration - 0.4));
    }

    try { videoEl.currentTime = target; } catch { /* ignorar */ }
    pendingSeekSeconds = null;
  }

  updateDuration();

  if (lastVideoState && !lastVideoState.paused) attemptPlay();
});

videoEl.addEventListener("timeupdate", () => {
  noteStreamProgress();

  const current = absoluteTime();
  if (!Number.isFinite(current)) return;

  if (!seeking) {
    seekEl.value = String(current);
    timeCurrentEl.textContent = formatTime(current);
  }
});

// Si el flujo se queda sin datos, el vigilante recarga desde la posición.
videoEl.addEventListener("waiting", scheduleStreamStallWatch);
videoEl.addEventListener("stalled", scheduleStreamStallWatch);

videoEl.addEventListener("play", () => {
  streamRetries = 0;
  updatePlayPause(false);
});

videoEl.addEventListener("pause", () => {
  clearStreamStallWatch();
  updatePlayPause(true);
});

videoEl.addEventListener("ended", () => {
  clearStreamStallWatch();
  if (!currentVideo) return;
  // El servidor decide: siguiente de la cola o volver al menú si era el último.
  send({ type: "videoEnded", sourceId: currentVideo.sourceId });
});

function scrubUrl(url: string): string {
  try {
    const parsed = new URL(url, window.location.origin);
    for (const key of [...parsed.searchParams.keys()]) {
      parsed.searchParams.set(key, "[redacted]");
    }
    return parsed.toString();
  } catch {
    return url.replace(/([?&][^=]+=)[^&]*/g, "$1[redacted]");
  }
}

/** Versión de la URL sin query sensible, para logs. */
function safeLogUrl(url: string | null | undefined): string {
  return scrubUrl(url ?? "");
}

const OWN_MEDIA_PATH = /^\/(media|yt|yt-mem|yt-stream)(\/|$)/;

function isOwnMediaSrc(url: string): boolean {
  try {
    return OWN_MEDIA_PATH.test(new URL(url, window.location.origin).pathname);
  } catch {
    return false;
  }
}

/** Quita `token` de la URL y devuelve ruta + query listas para `mediaUrl`. */
function stripTokenParam(url: string): string {
  try {
    const parsed = new URL(url, window.location.origin);
    parsed.searchParams.delete("token");
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url.replace(/([?&])token=[^&]*/, "$1").replace(/[?&]$/, "");
  }
}

async function retrySrcWithFreshToken(originalSrc: string): Promise<void> {
  await refreshMediaToken();
  videoEl.src = mediaUrl(stripTokenParam(originalSrc));
  videoEl.load();
  void attemptPlay();
}

videoEl.addEventListener("error", () => {
  clearStreamStallWatch();
  if (!currentVideo) return;

  const code = videoEl.error?.code;
  console.warn(
    "[Activity] Error al reproducir el vídeo",
    code,
    videoEl.error?.message,
    safeLogUrl(videoEl.currentSrc)
  );

  // ── 401/403 por token caducado o sin token: renueva y reintenta UNA vez. ──
  const currentSrc = videoEl.currentSrc ?? "";
  if (isOwnMediaSrc(currentSrc) && mediaRetryCount < 1) {
    mediaRetryCount += 1;
    hideAutoplay();
    window.setTimeout(() => { void retrySrcWithFreshToken(currentSrc); }, 400);
    return;
  }

  // ── Fallback de códec (YouTube): NO reintentar mismo archivo. ──
  // `MEDIA_ERR_SRC_NOT_SUPPORTED` (4) o `DECODER_ERROR_NOT_SUPPORTED`.
  // UNA vez por intento; no "Reconectando". Los vídeos directos no entran.
  const message = videoEl.error?.message ?? "";
  const isDecoderError =
    lastVideoState?.sourceType === "youtube" &&
    (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ||
      message.includes("DECODER_ERROR_NOT_SUPPORTED"));

  if (isDecoderError && currentVideo && lastVideoState) {
    const videoId =
      lastVideoState.youtubeId ??
      extractYoutubeId(lastVideoState.src) ??
      extractYoutubeId(videoEl.currentSrc) ??
      "";
    const codec =
      lastVideoState.codec ??
      lastVideoState.requestedCodec ??
      "unknown";
    const route = isStream()
      ? "stream"
      : usingMem
        ? "mem"
        : lastVideoState.src.startsWith("/yt/")
          ? "download"
          : "mem";
    const attemptKey = `${videoId}|${codec}|${lastVideoState.seekSeq ?? 0}|${safeLogUrl(videoEl.currentSrc)}`;

    // Antes de cambiar de códec, reintenta UNA vez la misma fuente: así un
    // 403 transitorio de YouTube no obliga a descargar otro formato.
    if (videoId && isStream() && sameSourceRetryKey !== attemptKey) {
      sameSourceRetryKey = attemptKey;
      playerTitleEl.textContent = "Reintentando vídeo…";
      window.setTimeout(() => {
        if (!isStream() || !currentVideo || !lastVideoState) return;
        hideAutoplay();
        reloadStream(Math.max(0, targetSeconds(lastVideoState)));
      }, 1200);
      return;
    }

    if (videoId && codecFailedAttempt !== attemptKey) {
      codecFailedAttempt = attemptKey;
      hideAutoplay();
      send({
        type: "videoCodecFailed",
        videoId,
        codec,
        route,
      });
      return; // no `Reconectando`, no `reloadStream`, no reintento mismo archivo
    }
  }

  // Si el flujo falla pero el MP4 en RAM ya está listo, cambia a él sin
  // volver a descargar: es más estable y permite seek instantáneo.
  const streamState = lastVideoState;
  if (isStream() && streamState?.memSrc) {
    usingMem = true;
    memSrcInUse = streamState.memSrc;
    streamSeekSeq = streamState.seekSeq ?? 0;
    streamRetries = 0;
    streamOffset = 0;
    seeking = false;
    pendingSeekSeconds = Math.max(0, targetSeconds(streamState));
    hideAutoplay();
    videoEl.preload = "auto";
    videoEl.src = mediaUrl(streamState.memSrc);
    videoEl.load();
    return;
  }

  // Streaming: un corte del flujo o un fallo al arrancar ffmpeg es
  // recuperable. Reintenta desde la posición actual antes de rendirse.
  if (isStream() && streamState && streamRetries < 4) {
    streamRetries += 1;
    const position = Math.max(0, targetSeconds(streamState));
    playerTitleEl.textContent = `Reconectando vídeo… (${streamRetries}/4)`;

    window.setTimeout(() => {
      if (!isStream() || !currentVideo) return;
      reloadStream(position);
    }, 500 * streamRetries);
    return;
  }

  playerTitleEl.textContent =
    code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
      ? `Formato no soportado o URL no reproducible. (código ${code ?? "?"})`
      : `No se pudo reproducir este vídeo. (código ${code ?? "?"})`;
});

videoEl.addEventListener("click", togglePlay);

// Controles
playPauseBtn.addEventListener("click", togglePlay);

seekEl.addEventListener("input", () => {
  seeking = true;
  timeCurrentEl.textContent = formatTime(Number(seekEl.value));
});

seekEl.addEventListener("change", () => {
  seeking = false;
  const position = Number(seekEl.value);
  if (!Number.isFinite(position)) return;

  seekEl.value = String(position);
  timeCurrentEl.textContent = formatTime(position);

  // En streaming no se puede seekear el flujo en curso: se pide al
  // servidor y todos recargan /yt-stream desde esa posición. Si este cliente
  // está usando el MP4 en RAM (`memSrc`), además busca localmente al instante.
  if (lastVideoState?.stream) {
    if (currentVideo) {
      send({ type: "videoSeek", positionMs: Math.round(position * 1000) });
    }
    if (!isStream()) {
      try { videoEl.currentTime = position; } catch { /* ignorar */ }
    }
    return;
  }

  try { videoEl.currentTime = position; } catch { /* ignorar */ }

  if (currentVideo) {
    send({ type: "videoSeek", positionMs: Math.round(position * 1000) });
  }
});

muteBtn.addEventListener("click", () => {
  videoEl.muted = !videoEl.muted;
  updateMuteIcon();
});

// Volumen entre 0 y 100 (0 silencia, 100 máximo). Es local de cada cliente.
volumeEl.addEventListener("input", () => {
  const percent = clampVolume(Number(volumeEl.value));
  volumeEl.value = String(percent);
  videoEl.volume = percent / 100;

  // Ajustar el volumen por encima de 0 reactiva el sonido si estaba muteado.
  if (percent > 0 && videoEl.muted) videoEl.muted = false;

  updateMuteIcon();
});

videoEl.addEventListener("volumechange", updateMuteIcon);

startBtn.addEventListener("click", () => {
  hideAutoplay();

  // YouTube-iframe: el gesto del usuario permite play().
  if (playerMode === "youtube") {
    // Registra el estado del reproductor antes de pedir play().
    console.log("[startBtn] youtube isReady", {
      isReady: getYoutubePlayer().isReady(),
      playerMode,
      youtubeMode,
      sourceType: lastVideoState?.sourceType ?? null,
    });

    getYoutubePlayer().play();
    ytPlaying = true;
    updatePlayPause(false);
    return;
  }

  if (lastVideoState?.stream) {
    if (videoEl.error) reloadStream(targetSeconds(lastVideoState));
    else attemptPlay();
    return;
  }
  if (lastVideoState && !lastVideoState.paused) {
    try { videoEl.currentTime = targetSeconds(lastVideoState); } catch { /* ignorar */ }
  }
  videoEl.play().catch((err: unknown) => {
    // Si el navegador rechaza la reproducción, se vuelve a mostrar el botón.
    console.error("[startBtn] videoEl.play() rejected", {
      name: err instanceof Error ? err.name : undefined,
      message: err instanceof Error ? err.message : String(err),
    });

    showAutoplay();
  });
});

async function openYoutubeExternal(): Promise<void> {
  const url = currentYoutubeUrl;
  if (!url) return;

  try {
    if (discordSdk) {
      await discordSdk.commands.openExternalLink({ url });
      return;
    }
  } catch (err) {
    console.warn("[Activity] openExternalLink falló, uso window.open:", err);
  }

  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch (err) {
    console.warn("[Activity] No se pudo abrir YouTube externo:", err);
  }
}

openYoutubeBtn.addEventListener("click", () => {
  void openYoutubeExternal();
});

closeVideoBtn.addEventListener("click", () => {
  send({ type: "videoStop" });
  stopVideo();
});

// ─────────────────────────────────────────────
// PANTALLA COMPLETA
// ─────────────────────────────────────────────

function updateFullscreenIcon(): void {
  const active = Boolean(document.fullscreenElement);
  fullscreenBtn.textContent = active ? "⤡" : "⛶";
  fullscreenBtn.setAttribute(
    "aria-label",
    active ? "Salir de pantalla completa" : "Pantalla completa"
  );
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }

    try {
      await playerEl.requestFullscreen();
    } catch {
      // Si el contenedor no puede, intenta con el vídeo.
      await videoEl.requestFullscreen();
    }
  } catch (err) {
    console.warn("[Activity] No se pudo cambiar a pantalla completa:", err);
  }
}

fullscreenBtn.addEventListener("click", () => {
  void toggleFullscreen();
});

document.addEventListener("fullscreenchange", updateFullscreenIcon);

// ─────────────────────────────────────────────
// MENÚ: VÍDEO
// ─────────────────────────────────────────────

function setVideoSource(source: "youtube" | "direct"): void {
  videoSource = source;

  const youtube = source === "youtube";
  srcYoutubeBtn.classList.toggle("active", youtube);
  srcDirectBtn.classList.toggle("active", !youtube);
  srcYoutubeBtn.setAttribute("aria-pressed", String(youtube));
  srcDirectBtn.setAttribute("aria-pressed", String(!youtube));
  videoModeEl.classList.toggle("hidden", !youtube);

  if (youtube) {
    videoUrlLabelEl.textContent = "URL de YouTube";
    videoUrlEl.placeholder = "https://www.youtube.com/watch?v=...";
  } else {
    videoUrlLabelEl.textContent = "URL del vídeo directo";
    videoUrlEl.placeholder = "https://.../video.mp4";
  }

  videoUrlEl.value = "";
  clearVideoError();
  updateVideoHint();
}

function setYoutubeMode(mode: "stream" | "download" | "iframe"): void {
  youtubeMode = mode;
  const stream = mode === "stream";
  const iframe = mode === "iframe";

  modeStreamBtn.classList.toggle("active", stream);
  modeDownloadBtn.classList.toggle("active", mode === "download");
  modeIframeBtn.classList.toggle("active", iframe);
  modeStreamBtn.setAttribute("aria-pressed", String(stream));
  modeDownloadBtn.setAttribute("aria-pressed", String(mode === "download"));
  modeIframeBtn.setAttribute("aria-pressed", String(iframe));

  updateVideoHint();
}

function updateVideoHint(): void {
  if (videoSource === "direct") {
    videoHintEl.textContent =
      "URL directa a un MP4/WebM (no una página web) o ruta /media/... servida por Aiko.";
    return;
  }

  videoHintEl.textContent =
    youtubeMode === "stream"
      ? "Rápido: se reproduce al momento sin descargar nada. Buscar tarda un par de segundos."
      : "Calidad: se descarga y se mezcla en el servidor; tarda más y ocupa disco.";
}

function showVideoError(message: string): void {
  videoErrorEl.textContent = message;
}

function clearVideoError(): void {
  videoErrorEl.textContent = "";
}

// ─────────────────────────────────────────────
// COLA DE VÍDEOS
// ─────────────────────────────────────────────

function renderQueue(): void {
  queueListEl.replaceChildren();
  queueCountEl.textContent = queueItems.length
    ? `${queueItems.length} vídeo${queueItems.length === 1 ? "" : "s"}`
    : "";
  queueEmptyEl.classList.toggle("hidden", queueItems.length > 0);
  queueClearBtn.disabled = queueItems.length === 0;

  const count = queueItems.length;
  quickQueueBadgeEl.textContent = count > 9 ? "9+" : String(count);
  quickQueueBadgeEl.classList.toggle("hidden", count === 0);
  quickQueueCountEl.textContent = count ? `${count} en cola` : "Vacía";

  // Saltar solo tiene sentido si hay algo esperando en la cola.
  skipVideoBtn.classList.toggle("hidden", count === 0);
  skipVideoBtn.title = count
    ? `Siguiente de la cola (${count} en espera)`
    : "Siguiente de la cola";
  skipVideoBtn.setAttribute(
    "aria-label",
    count ? `Siguiente de la cola (${count} en espera)` : "Siguiente de la cola"
  );

  queueItems.forEach((item, index) => {
    const li = document.createElement("li");
    li.className = "queue-item";

    const num = document.createElement("span");
    num.className = "queue-num";
    num.textContent = String(index + 1);

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "queue-play";
    playBtn.title = "Reproducir ahora";

    const title = document.createElement("span");
    title.className = "queue-title";
    title.textContent = item.title || "Vídeo";

    const meta = document.createElement("span");
    meta.className = "queue-meta";
    meta.textContent = item.sourceType === "youtube" ? "YouTube" : "Directo";

    playBtn.append(title, meta);
    playBtn.addEventListener("click", () => {
      clearVideoError();
      send({ type: "queuePlay", queueId: item.id });
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "queue-remove";
    removeBtn.textContent = "✕";
    removeBtn.title = "Quitar de la cola";
    removeBtn.setAttribute("aria-label", `Quitar ${item.title || "vídeo"}`);
    removeBtn.addEventListener("click", () => {
      send({ type: "queueRemove", queueId: item.id });
    });

    li.append(num, playBtn, removeBtn);
    queueListEl.appendChild(li);
  });
}

function addVideoToQueue(): void {
  const raw = videoUrlEl.value.trim();

  if (!raw) {
    showVideoError("Pega una URL.");
    return;
  }

  clearVideoError();

  if (videoSource === "youtube") {
    const id = extractYoutubeId(raw);
    if (!id) {
      showVideoError("No reconozco una URL/ID de YouTube.");
      return;
    }

    if (youtubeMode === "iframe") {
      showVideoError(
        "La cola no está disponible en modo Iframe. Usa Rápido o Calidad."
      );
      return;
    }

    send({
      type: "queueAdd",
      sourceType: "youtube",
      url: raw,
      playMode: youtubeMode,
    });
    videoUrlEl.value = "";
    return;
  }

  if (!isDirectVideoUrl(raw)) {
    showVideoError("Necesito una URL directa a MP4/WebM (https://…) o /media/…");
    return;
  }

  send({
    type: "queueAdd",
    sourceType: "direct",
    src: raw,
    title: titleFromUrl(raw),
  });
  videoUrlEl.value = "";
}

// ─────────────────────────────────────────────
// COLA RÁPIDA SOBRE EL VÍDEO
// ─────────────────────────────────────────────

function setQuickQueueMessage(
  text: string,
  kind: "ok" | "error" | "" = ""
): void {
  quickQueueMsgEl.textContent = text;
  quickQueueMsgEl.classList.toggle("error", kind === "error");
  quickQueueMsgEl.classList.toggle("ok", kind === "ok");
}

function setQuickQueueOpen(open: boolean): void {
  quickQueueEl.classList.toggle("hidden", !open);
  quickQueueBtn.setAttribute("aria-expanded", String(open));

  if (open) {
    setQuickQueueMessage("");
    quickQueueUrlEl.focus({ preventScroll: true });
  }
}

/**
 * Modo de YouTube para la cola rápida: imita lo que se está viendo.
 * Si el vídeo actual va por streaming, Rápido; si es una descarga (/yt/),
 * Calidad. Si no hay pista, usa la última elección del menú.
 */
function quickQueueYoutubeMode(): "stream" | "download" {
  if (lastVideoState?.sourceType === "youtube" && lastVideoState.stream) {
    return "stream";
  }
  if (lastVideoState?.src?.startsWith("/yt/")) return "download";
  return youtubeMode === "download" ? "download" : "stream";
}

function addQuickQueue(): void {
  const raw = quickQueueUrlEl.value.trim();

  if (!raw) {
    setQuickQueueMessage("Pega una URL.", "error");
    return;
  }

  const videoId = extractYoutubeId(raw);
  if (videoId) {
    send({
      type: "queueAdd",
      sourceType: "youtube",
      url: raw,
      playMode: quickQueueYoutubeMode(),
    });
    quickQueueUrlEl.value = "";
    setQuickQueueMessage("Añadido a la cola.", "ok");
    return;
  }

  if (!isDirectVideoUrl(raw)) {
    setQuickQueueMessage("URL de YouTube o MP4/WebM no válida.", "error");
    return;
  }

  send({
    type: "queueAdd",
    sourceType: "direct",
    src: raw,
    title: titleFromUrl(raw),
  });
  quickQueueUrlEl.value = "";
  setQuickQueueMessage("Añadido a la cola.", "ok");
}

quickQueueBtn.addEventListener("click", () => {
  setQuickQueueOpen(quickQueueEl.classList.contains("hidden"));
});

quickQueueAddBtn.addEventListener("click", addQuickQueue);

skipVideoBtn.addEventListener("click", () => {
  send({ type: "videoSkip" });
});

quickQueueUrlEl.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  addQuickQueue();
});

// Cerrar al pulsar fuera o con Escape (no afecta al vídeo).
document.addEventListener("pointerdown", (event) => {
  if (quickQueueEl.classList.contains("hidden")) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (quickQueueEl.contains(target) || quickQueueBtn.contains(target)) return;
  setQuickQueueOpen(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (quickQueueEl.classList.contains("hidden")) return;
  setQuickQueueOpen(false);
});

// extractYoutubeId vive en `./youtube-player` (watch?v=, youtu.be, shorts,
// embed, youtube-nocookie, `/.proxy/youtube/embed/...`, ID pelado).

function isDirectVideoUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;

  // Una URL de YouTube NO es un archivo de vídeo directo: va al reproductor
  // YouTube (iframe), no a `<video src=...>` (eso da MEDIA_ERR_SRC_NOT_SUPPORTED, código 4).
  if (extractYoutubeId(value)) return false;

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

function startVideoFromInput(): void {
  const raw = videoUrlEl.value.trim();

  if (!raw) {
    showVideoError("Pega una URL.");
    return;
  }

  clearVideoError();

  if (videoSource === "youtube") {
    const id = extractYoutubeId(raw);
    if (!id) {
      showVideoError("No reconozco una URL/ID de YouTube.");
      return;
    }

    // Modo iframe: NO pasa por el servidor del bot; usa la IFrame Player API
    // con `/.proxy/youtube/embed/ID`. El reproductor se elige por sourceType.
    if (youtubeMode === "iframe") {
      applyVideoState({
        type: "video",
        sourceType: "youtube",
        sourceId: id,
        youtubeId: id,
        title: id,
        // src proxificado; playerModeFor() lo detecta y usa el iframe.
        src: youtubeEmbedSrc(id),
        positionMs: 0,
        paused: false,
        preparing: false,
        externalUrl: `https://www.youtube.com/watch?v=${id}`,
        serverNow: Date.now(),
      });
      return;
    }

    send({
      type: "videoPlay",
      sourceType: "youtube",
      url: raw,
      playMode: youtubeMode,
    });
    return;
  }

  if (!isDirectVideoUrl(raw)) {
    showVideoError("Necesito una URL directa a MP4/WebM (https://…).");
    return;
  }

  send({
    type: "videoPlay",
    sourceType: "direct",
    src: raw,
    url: raw,
    title: titleFromUrl(raw),
  });
}

srcYoutubeBtn.addEventListener("click", () => setVideoSource("youtube"));
srcDirectBtn.addEventListener("click", () => setVideoSource("direct"));
modeStreamBtn.addEventListener("click", () => setYoutubeMode("stream"));
modeDownloadBtn.addEventListener("click", () => setYoutubeMode("download"));
modeIframeBtn.addEventListener("click", () => setYoutubeMode("iframe"));
openVideoBtn.addEventListener("click", startVideoFromInput);
queueAddBtn.addEventListener("click", addVideoToQueue);
queueClearBtn.addEventListener("click", () => {
  clearVideoError();
  send({ type: "queueClear" });
});

videoUrlEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    startVideoFromInput();
  }
});

videoUrlEl.addEventListener("input", clearVideoError);

// ─────────────────────────────────────────────
// CLIENT ID
// ─────────────────────────────────────────────
// 1) En build: import.meta.env.VITE_CLIENT_ID.
// 2) Si no está, se lo pedimos a Express (/config.json) leyendo CLIENT_ID
//    del .env del bot. El client ID es público, no es un secreto.

async function resolveClientId(): Promise<string> {
  const fromEnv = (import.meta.env.VITE_CLIENT_ID as string | undefined)?.trim();
  if (fromEnv) return fromEnv;

  const res = await fetch("/config.json", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`No se pudo leer /config.json (HTTP ${res.status})`);
  }

  const data = (await res.json()) as { clientId?: string };
  const clientId = data.clientId?.trim();

  if (!clientId) {
    throw new Error(
      "Falta el client ID. Define VITE_CLIENT_ID o CLIENT_ID en el .env del bot."
    );
  }

  return clientId;
}

// ─────────────────────────────────────────────
// AUTENTICACIÓN (sesión firmada corta + token de medios)
// ─────────────────────────────────────────────

interface ActivitySessionData {
  token: string;
  expiresAt: number;
  guildId: string;
  userId: string;
}

let session: ActivitySessionData | null = null;
let sessionPromise: Promise<ActivitySessionData> | null = null;

let mediaToken = "";
let mediaTokenExpiresAt = 0;
let mediaTokenTimer: number | null = null;

/** Crea una sesión verificada contra la Activity real. */
async function createSession(clientId: string): Promise<ActivitySessionData> {
  if (!discordSdk) throw new Error("Discord SDK no inicializado.");

  const instanceId = discordSdk.instanceId;
  if (!instanceId) throw new Error("Sin instanceId: abre esta Actividad desde Discord.");

  // `authorize` pide un `code` OAuth2; el canje + verificación ocurren
  // SIEMPRE en el servidor con el client secret. El cliente nunca lo ve.
  const authorized = await discordSdk.commands.authorize({
    client_id: clientId,
    response_type: "code",
    prompt: "none",
    state: crypto.randomUUID(),
    scope: ["identify"],
  });

  const res = await fetch("/api/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: authorized.code, instanceId }),
  });

  const data = (await res.json().catch(() => null)) as
    | (Partial<ActivitySessionData> & { message?: string; expiresAt?: number })
    | null;

  if (!res.ok || !data?.token || !data.guildId) {
    const reason = data?.message || `HTTP ${res.status}`;
    throw new Error(`No se pudo verificar la sesión: ${reason}`);
  }

  return {
    token: data.token,
    expiresAt: Number(data.expiresAt ?? 0) || Date.now() + 30 * 60_000,
    guildId: String(data.guildId),
    userId: String(data.userId ?? ""),
  };
}

async function getSession(): Promise<ActivitySessionData> {
  if (session && session.expiresAt - Date.now() > 30_000) return session;

  // Varias llamadas a la vez comparten la misma autorización.
  if (!sessionPromise) {
    sessionPromise = createSession(resolveClientIdCached)
      .then((created) => {
        session = created;
        return created;
      })
      .finally(() => {
        sessionPromise = null;
      });
  }

  return sessionPromise;
}

let resolveClientIdCached = "";

/** `fetch` autenticado con la sesión; reintenta una vez si caducó. */
async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    const current = await getSession();
    const headers = new Headers(init.headers ?? {});
    headers.set("Authorization", `Bearer ${current.token}`);
    return fetch(url, { ...init, headers });
  };

  let res = await attempt();

  if (res.status === 401) {
    session = null;
    res = await attempt();
  }

  return res;
}

/** Pide un token temporal para /media y /yt* (viaja en la URL, sin cabeceras). */
async function refreshMediaToken(): Promise<void> {
  try {
    const res = await apiFetch("/api/media-token", { method: "POST" });
    if (!res.ok) return;

    const data = (await res.json()) as { token?: string; expiresAt?: number };
    if (!data.token) return;

    mediaToken = data.token;
    mediaTokenExpiresAt = Number(data.expiresAt ?? 0) || Date.now() + 10 * 60_000;
  } catch (err) {
    console.warn("[Activity] No se pudo renovar el token de medios:", err);
  }
}

function startMediaTokenRefresh(): void {
  if (mediaTokenTimer !== null) return;

  // Renueva antes de que expire; el servidor da tokens cortos.
  mediaTokenTimer = window.setInterval(() => {
    void refreshMediaToken();
  }, 5 * 60_000);
}

/**
 * Añade el token temporal a una URL servida por el propio bot
 * (<video> no puede mandar cabeceras). No toca URLs externas.
 */
function mediaUrl(url: string): string {
  if (!url) return url;
  // No toca URLs externas ni rutas estáticas públicas.
  if (!/^\/(media|yt|yt-mem|yt-stream)(\/|$)/.test(url)) return url;
  if (!mediaToken || !mediaTokenExpiresAt) {
    void refreshMediaToken();
    return url;
  }
  if (Date.now() >= mediaTokenExpiresAt - 5_000) void refreshMediaToken();

  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(mediaToken)}`;
}

// ─────────────────────────────────────────────
// WEBSOCKET (con reconexión exponencial)
// ─────────────────────────────────────────────

function send(data: unknown): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
  }
}

function buildSocketUrl(): string {
  // Discord eliminó el prefijo /.proxy/ de las rutas de Activity.
  // Las peticiones van directas al mapping raíz (/) del túnel.
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  // El token NO sale en logs; es de vida corta y necesario porque el
  // WebSocket no admite cabeceras. El servidor no lo imprime.
  const token = session?.token ?? "";
  return `${protocol}//${location.host}/ws?session=${encodeURIComponent(token)}`;
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null) return;

  const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
  attempt += 1;

  setStatus(`Reconectando en ${Math.ceil(delay / 1000)} s…`, true);

  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, delay);
}

function handleMessage(raw: string): void {
  let message: ServerMessage;

  try {
    message = JSON.parse(raw) as ServerMessage;
  } catch {
    return;
  }

  if (!message || typeof message !== "object") return;

  switch (message.type) {
    case "show":
      handleGifShow(message.gif);
      break;
    case "hide":
      handleGifHide();
      break;
    case "video":
      applyVideoState(message);
      break;
    case "queue":
      if (Array.isArray(message.items)) {
        queueItems = message.items;
        renderQueue();
      }
      break;
    case "queueError":
      showVideoError(message.message || "No se pudo actualizar la cola.");
      setQuickQueueMessage(
        message.message || "No se pudo actualizar la cola.",
        "error"
      );
      break;
    case "videoStop":
      stopVideo();
      break;
    case "videoError": {
      console.warn("[Activity] Error del servidor:", message.message);
      hidePreparing();
      const externalUrl = message.externalUrl ?? currentYoutubeUrl ?? null;
      stopVideo();
      // `stopVideo` limpia estado; conserva URL para "Abrir en YouTube".
      currentYoutubeUrl = externalUrl;
      openYoutubeBtn.classList.toggle("hidden", !externalUrl);
      hideAutoplay();
      showVideoError(message.message || "No se pudo reproducir.");
      break;
    }
    default:
      break;
  }
}

async function connect(): Promise<void> {
  let current: ActivitySessionData;
  try {
    current = await getSession();
  } catch (err) {
    console.error("[Activity] No se pudo verificar la sesión:", err);
    setStatus("No se pudo verificar la sesión. Revisa la consola.", true);
    scheduleReconnect();
    return;
  }

  const guildId = current.guildId;
  if (!guildId) {
    setStatus("Abre esta Actividad desde un canal de voz.", true);
    return;
  }

  // El token de medios es aparte y corto; se renueva en segundo plano.
  if (!mediaToken) await refreshMediaToken();
  startMediaTokenRefresh();

  try {
    socket = new WebSocket(buildSocketUrl());
  } catch (err) {
    console.warn("[Activity] No se pudo crear el WebSocket:", err);
    scheduleReconnect();
    return;
  }

  socket.addEventListener("open", () => {
    attempt = 0;
    setStatus("Conectado.");
  });

  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") handleMessage(event.data);
  });

  socket.addEventListener("error", () => {
    // El evento "close" se encarga de la reconexión.
  });

  socket.addEventListener("close", () => {
    socket = null;
    scheduleReconnect();
  });
}

// ─────────────────────────────────────────────
// ARRANQUE
// ─────────────────────────────────────────────

async function main(): Promise<void> {
  hideGifToast();
  updateBodyModes();
  setVideoSource("youtube");
  setYoutubeMode("stream");
  renderQueue();
  setStatus("Conectando con Discord…");

  const clientId = await resolveClientId();
  resolveClientIdCached = clientId; // para renovar la sesión al reconectar
  discordSdk = new DiscordSDK(clientId);

  await discordSdk.ready();

  // Discord proxy + CSP: reescribe fetch/XHR/src hacia `/.proxy/...` y
  // registra violaciones CSP y fetch bloqueados. DEBE ir tras ready().
  applyUrlMappings();

  // Sesión verificada + WebSocket. El guildId sale del servidor (de la
  // instancia verificada con Discord), nunca del `guildId` del cliente.
  setStatus("Verificando sesión…");
  await connect();
}

main().catch((err) => {
  console.error("[Activity] Error de arranque:", err);
  setStatus("No se pudo iniciar la Actividad. Revisa la consola.", true);
});
