// ─────────────────────────────────────────────
// REPRODUCTOR YOUTUBE (IFrame Player API) dentro de Discord
// ─────────────────────────────────────────────
// Un `<video src="https://youtube.com/watch?v=...">` NO es un archivo de
// vídeo: YouTube sirve una página HTML, no MP4/WebM directo, y Discord
// además bloquea el autoplay sin gesto. Por eso YouTube usa un `<iframe>`
// con la IFrame Player API.
//
// Dentro de una Actividad de Discord, el iframe debe servirse por el proxy
// de la Activity: `/.proxy/youtube/embed/VIDEO_ID` (o youtube-nocookie), y
// `patchUrlMappings` reescribe las URLs. Los episodios del anime NO pasan por
// aquí: siguen usando `<video>` con `/media/...`.
//
// Ver URL Mappings que hay que poner en el Developer Portal en el README /
// respuesta; aquí se reflejan los `prefix` para `patchUrlMappings`.

export type YTErrorCode = 2 | 5 | 100 | 101 | 150 | 153;

export interface YTErrorEvent {
  data: number;
  target?: YTPlayer;
}

export interface YTStateChangeEvent {
  data: number;
  target?: YTPlayer;
}

export interface YTPlayerVars {
  autoplay?: 0 | 1;
  mute?: 0 | 1;
  controls?: 0 | 1;
  playsinline?: 0 | 1;
  rel?: 0 | 1;
  modestbranding?: 0 | 1;
  origin?: string;
  enablejsapi?: 0 | 1;
  fs?: 0 | 1;
  iv_load_policy?: 1 | 3;
  cc_load_policy?: 0 | 1;
  widget_referrer?: string;
  hl?: string;
  start?: number;
}

export interface YTPlayerOptions {
  videoId?: string;
  host?: string;
  width?: string | number;
  height?: string | number;
  playerVars?: YTPlayerVars;
  events?: {
    onReady?: (event: { target: YTPlayer }) => void;
    onStateChange?: (event: YTStateChangeEvent) => void;
    onError?: (event: YTErrorEvent) => void;
    onApiChange?: () => void;
    onAutoplayBlocked?: () => void;
  };
}

export interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setVolume(volume: number): void;
  getVolume(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(videoId: string, startSeconds?: number): void;
  cueVideoById(videoId: string, startSeconds?: number): void;
  getVideoData(): { video_id: string; title: string; author: string };
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

export interface YTNamespace {
  Player: new (element: HTMLElement | string, options: YTPlayerOptions) => YTPlayer;
  PlayerState: { UNSTARTED: -1; ENDED: 0; PLAYING: 1; PAUSED: 2; BUFFERING: 3; CUED: 5 };
  loaded: number;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

// Prefijos de proxy (Discord reescribe `/.proxy/<prefix>/...` al target).
export const YOUTUBE_PROXY_PREFIX = "/.proxy/youtube";
export const YOUTUBE_NOCOOKIE_PROXY_PREFIX = "/.proxy/youtube-nocookie";

// De dónde se carga `iframe_api`. Por defecto vía proxy de Discord.
export const YOUTUBE_IFRAME_API_SRC = "/.proxy/gstatic/youtube/iframe_api";
export const YOUTUBE_IFRAME_API_FALLBACK_SRC =
  "https://www.gstatic.com/youtube/iframe_api";

/** Códigos de error del IFrame Player API de YouTube. */
export const YT_ERROR_MESSAGES: Record<number, string> = {
  2: "El vídeo no se puede reproducir (ID inválido o parámetro incorrecto).",
  5: "El vídeo no se puede reproducir en el reproductor HTML5.",
  100: "El vídeo no existe o no está disponible.",
  // 101/150: el dueño no permite reproducirlo fuera de YouTube.
  101: "El dueño no permite reproducir este vídeo embebido. Ábrelo en YouTube.",
  150: "El dueño no permite reproducir este vídeo embebido. Ábrelo en YouTube.",
  // 153: no se pudo determinar el dominio origen / restricción de embedding.
  153: "YouTube no pudo verificar el origen del embed. Ábrelo en YouTube.",
};

export function ytErrorMessage(code: number): string {
  return YT_ERROR_MESSAGES[code] ?? `Error de YouTube (código ${code}). Ábrelo en YouTube.`;
}

// ─────────────────────────────────────────────
// EXTRACCIÓN DE VIDEO_ID
// ─────────────────────────────────────────────

const YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Extrae el VIDEO_ID (11 caracteres) de:
 *   - https://www.youtube.com/watch?v=ID  (+ &list=..., &t=..., etc.)
 *   - https://www.youtube.com/watch?v=ID&feature=share
 *   - https://youtu.be/ID  (+ ?t=..., &..., #...)
 *   - https://www.youtube.com/shorts/ID
 *   - https://www.youtube.com/embed/ID
 *   - https://www.youtube-nocookie.com/embed/ID
 *   - https://www.youtube.com/live/ID  y  https://www.youtube.com/v/ID
 *   - /.proxy/youtube/embed/ID  (ruta ya proxificada)
 *   - ID pelado de 11 caracteres
 * Devuelve `null` si no hay un ID válido.
 */
export function extractYoutubeId(rawInput: string): string | null {
  const raw = (rawInput ?? "").trim();
  if (!raw) return null;

  // ID pelado.
  if (YT_ID_RE.test(raw)) return raw;

  // Ruta ya proxificada: /.proxy/youtube/embed/ID, /.proxy/youtube/.../ID
  const proxyMatch = raw.match(/\/\.proxy\/youtube(?:-nocookie)?\/(?:embed|shorts|v|live)?\/?([a-zA-Z0-9_-]{11})(?:[/?#&].*)?$/i);
  if (proxyMatch?.[1]) return proxyMatch[1];

  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, "").replace(/^m\./, "");

  // youtu.be/ID
  if (host === "youtu.be" || host.endsWith(".youtu.be")) {
    const id = url.pathname.split("/").filter(Boolean)[0];
    return id ? cleanId(id) : null;
  }

  const isYoutubeHost =
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtube-nocookie.com" ||
    host.endsWith(".youtube-nocookie.com") ||
    host === "youtube.googleapis.com";

  if (!isYoutubeHost) return null;

  // /watch?v=ID
  const v = url.searchParams.get("v");
  if (v) return cleanId(v);

  // /embed/ID, /shorts/ID, /live/ID, /v/ID, /e/ID
  const parts = url.pathname.split("/").filter(Boolean);
  const idx = parts.findIndex((p) => ["embed", "shorts", "live", "v", "e"].includes(p));
  if (idx >= 0 && parts[idx + 1]) return cleanId(parts[idx + 1]);

  return null;
}

function cleanId(value: string): string | null {
  // Corta en separadores que no son del ID.
  const id = value.split(/[/?#&.]/)[0] ?? "";
  return YT_ID_RE.test(id) ? id : null;
}

// ─────────────────────────────────────────────
// CONSTRUCCIÓN DEL SRC PROXIFICADO
// ─────────────────────────────────────────────

/** `/.proxy/youtube/embed/VIDEO_ID?...` (o youtube-nocookie). */
export function youtubeEmbedSrc(
  videoId: string,
  opts: { nocookie?: boolean; origin?: string; host?: string } = {}
): string {
  const prefix = opts.nocookie ? YOUTUBE_NOCOOKIE_PROXY_PREFIX : YOUTUBE_PROXY_PREFIX;
  const params = new URLSearchParams({
    enablejsapi: "1",
    playsinline: "1",
    rel: "0",
    modestbranding: "1",
    fs: "0",
    iv_load_policy: "3",
    // origin para la API; dentro de Discord es el origen de la Activity.
    origin: opts.origin ?? (typeof location !== "undefined" ? location.origin : ""),
  });
  const base = opts.host ? `${opts.host}${prefix}` : prefix;
  return `${base}/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

// ─────────────────────────────────────────────
// CARGA DE LA IFRAME API
// ─────────────────────────────────────────────

let apiPromise: Promise<YTNamespace> | null = null;

export function loadIframeApi(src: string = YOUTUBE_IFRAME_API_SRC): Promise<YTNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("window no disponible"));
  }

  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    // Encadena sin pisar un callback previo.
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        prevReady?.();
      } finally {
        if (window.YT?.Player) resolve(window.YT);
        else reject(new Error("window.YT.Player no disponible"));
      }
    };

    const existing = document.querySelector<HTMLScriptElement>('script[data-yt-iframe-api]');
    if (existing) return; // ya está cargando; espera onYouTubeIframeAPIReady

    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.ytIframeApi = "1";
    script.addEventListener("error", () => {
      console.error("[YouTube] No se pudo cargar iframe_api:", src);
      // Fallback a gstatic directo (no proxificado).
      if (src !== YOUTUBE_IFRAME_API_FALLBACK_SRC) {
        apiPromise = null;
        loadIframeApi(YOUTUBE_IFRAME_API_FALLBACK_SRC).then(resolve, reject);
        return;
      }
      reject(new Error("No se pudo cargar la IFrame Player API de YouTube."));
    });
    document.head.appendChild(script);
  });

  return apiPromise;
}

// ─────────────────────────────────────────────
// REPRODUCTOR
// ─────────────────────────────────────────────

export interface YouTubePlayerHandlers {
  onError?: (code: number, message: string) => void;
  onReady?: () => void;
  onStateChange?: (state: number) => void;
  onAutoplayBlocked?: () => void;
}

export class YouTubePlayer {
  readonly iframe: HTMLIFrameElement;
  private player: YTPlayer | null = null;
  private videoId: string | null = null;
  private ready = false;
  private readonly handlers: YouTubePlayerHandlers;
  private readonly host: string;
  private readonly nocookie: boolean;

  constructor(
    iframe: HTMLIFrameElement,
    handlers: YouTubePlayerHandlers = {},
    opts: { host?: string; nocookie?: boolean } = {}
  ) {
    this.iframe = iframe;
    this.handlers = handlers;
    this.nocookie = Boolean(opts.nocookie);
    // `host` para YT.Player: origen + prefijo proxificado.
    const prefix = this.nocookie ? YOUTUBE_NOCOOKIE_PROXY_PREFIX : YOUTUBE_PROXY_PREFIX;
    this.host = opts.host ?? `${location.origin}${prefix}`;
  }

  async load(videoId: string, startSeconds = 0): Promise<void> {
    const id = extractYoutubeId(videoId) ?? videoId.trim();
    if (!YT_ID_RE.test(id)) {
      this.reportError(2, `ID de YouTube inválido: "${videoId}"`);
      return;
    }

    this.videoId = id;

    const api = await loadIframeApi();

    // Si ya existe, reutiliza y cambia de vídeo.
    if (this.player) {
      this.player.loadVideoById(id, Math.max(0, Math.floor(startSeconds)));
      return;
    }

    // Asegura que el iframe no tenga un src manual que entre en conflicto.
    this.iframe.removeAttribute("src");

    const origin = location.origin;
    this.player = new api.Player(this.iframe, {
      videoId: id,
      host: this.host,
      width: "100%",
      height: "100%",
      playerVars: {
        autoplay: 0,
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        fs: 0,
        iv_load_policy: 3,
        enablejsapi: 1,
        origin,
        start: Math.max(0, Math.floor(startSeconds)),
      },
      events: {
        onReady: () => {
          this.ready = true;
          this.handlers.onReady?.();
        },
        onStateChange: (event: YTStateChangeEvent) => {
          this.handlers.onStateChange?.(event.data);
        },
        onError: (event: YTErrorEvent) => {
          const code = Number(event?.data ?? -1);
          this.reportError(code, ytErrorMessage(code));
        },
        onAutoplayBlocked: () => {
          console.warn("[YouTube] autoplay bloqueado; se requiere gesto del usuario.");
          this.handlers.onAutoplayBlocked?.();
        },
      },
    });
  }

  /** Construye manualmente el src `/.proxy/youtube/embed/...` (alternativa). */
  src(videoId: string): string {
    return youtubeEmbedSrc(videoId, { nocookie: this.nocookie });
  }

  play(): void {
    this.player?.playVideo();
  }

  pause(): void {
    this.player?.pauseVideo();
  }

  stop(): void {
    try {
      this.player?.stopVideo();
    } catch {
      /* ignorar */
    }
  }

  mute(): void {
    this.player?.mute();
  }

  unMute(): void {
    this.player?.unMute();
  }

  /** Volumen 0–100. */
  setVolume(percent: number): void {
    const v = Math.max(0, Math.min(100, Math.round(percent)));
    this.player?.setVolume(v);
  }

  seekTo(seconds: number): void {
    this.player?.seekTo(Math.max(0, seconds), true);
  }

  getCurrentTime(): number {
    try {
      return this.player?.getCurrentTime() ?? 0;
    } catch {
      return 0;
    }
  }

  isReady(): boolean {
    return this.ready;
  }

  currentVideoId(): string | null {
    return this.videoId;
  }

  destroy(): void {
    try {
      this.player?.destroy();
    } catch {
      /* ignorar */
    }
    this.player = null;
    this.ready = false;
    this.videoId = null;
    try {
      this.iframe.removeAttribute("src");
    } catch {
      /* ignorar */
    }
  }

  private reportError(code: number, message: string): void {
    console.error("[YouTube] onError", { code, message, videoId: this.videoId });
    this.handlers.onError?.(code, message);
  }
}
