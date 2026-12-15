// ─────────────────────────────────────────────
// YOUTUBE → MP4 LOCAL (yt-dlp + ffmpeg)
// ─────────────────────────────────────────────
// Discord bloquea el iframe de YouTube dentro de la Actividad (el embed
// queda en blanco). Por eso NO embebemos nada: el servidor descarga el
// vídeo con yt-dlp, lo mezcla a MP4 con ffmpeg y lo sirve en /yt/:id con
// soporte de Range. El cliente usa el reproductor `<video>` habitual
// (seek, volumen, pantalla completa y sincronización entre espectadores).

import { execFile, spawn } from "child_process";
import type { ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

export type YoutubeStatus = "preparing" | "ready" | "error";
export type YoutubePhase = "metadata" | "download" | "merge" | "done" | "error";

export interface YoutubeJob {
  videoId: string;
  status: YoutubeStatus;
  phase: YoutubePhase;
  /** 0–100 */
  progress: number;
  title: string;
  durationMs: number;
  file: string | null;
  error: string | null;
  /** Códec real de vídeo normalizado (`av01`/`vp09`/`avc1`/`unknown`/...). */
  codec: string;
  /** Códec pedido al preparar (`av01`/`vp09`/`avc1`). */
  requestedCodec?: string;
}

type Listener = (job: YoutubeJob) => void;

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VIDEO_EXTS = new Set([".mp4", ".webm", ".mkv", ".mov", ".m4v"]);
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

const jobs = new Map<string, YoutubeJob>();
const listeners = new Map<string, Set<Listener>>();
const running = new Map<string, Promise<void>>();

const streamCache = new Map<string, StreamSources>();
const streamInflight = new Map<string, Promise<StreamSources>>();

/** Clave de caché que incluye códec: cambiar códec no sirve archivo viejo. */
function jobKey(videoId: string, codec?: string | null): string {
  return `${videoId}|${normalizeCodec(codec ?? "unknown")}`;
}

function sourceKey(videoId: string, codec?: string | null): string {
  const c = normalizeCodec(codec ?? "unknown");
  return `${videoId}|${c}`;
}

function codecCachePart(codec?: string | null): string {
  return normalizeCodec(codec ?? "unknown").replace(/[^a-zA-Z0-9_-]/g, "_");
}

let cacheDirValue: string | null = null;
let ytdlpValue: string | null = null;

export interface StreamSources {
  videoId: string;
  videoUrl: string;
  audioUrl: string | null;
  videoSize: number;
  audioSize: number;
  title: string;
  durationMs: number;
  expiresAt: number;
  /** Códec pedido normalizado (av01|vp09|avc1|otro). */
  requestedCodec?: string;
  /** Códec real de vídeo reportado por yt-dlp (`vcodec`). */
  codec: string;
  /** Códec real de audio reportado por yt-dlp (`acodec`). */
  audioCodec?: string;
  /** Cabeceras que YouTube exige para descargar estos formatos. */
  headers?: Record<string, string>;
}

/** Cabeceras por defecto si yt-dlp no las entrega (formato antiguo). */
export const YOUTUBE_DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-us,en;q=0.5",
};

/** `true` si la URL es un manifiesto HLS: no se puede tratar como MP4. */
export function isManifestUrl(url: string): boolean {
  return /\/api\/manifest\/|\.m3u8(\?|$)/i.test(url);
}

/** Códecs soportados en `YT_PREFERRED_CODECS`. */
export const SUPPORTED_CODECS = ["av01", "vp09", "avc1"] as const;
export type SupportedCodec = (typeof SUPPORTED_CODECS)[number];
export const DEFAULT_PREFERRED_CODECS = "av01,vp09,avc1";

/** Normaliza `av01.*`, `vp9`, `vp09.*`, `avc1.*`, `h264`... a familia. */
export function normalizeCodec(value: string | null | undefined): string {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v || v === "none" || v === "null") return "unknown";
  if (v.startsWith("av01") || v.startsWith("av1")) return "av01";
  if (v.startsWith("vp09") || v.startsWith("vp9")) return "vp09";
  if (v.startsWith("avc1") || v.startsWith("h264") || v === "avc") return "avc1";
  return v.split(/[.\s,]/)[0] || "unknown";
}

export function isSupportedCodec(value: string): value is SupportedCodec {
  return (SUPPORTED_CODECS as readonly string[]).includes(value);
}

/** Lista ordenada. `YT_PREFERRED_CODECS`, default `av01,vp09,avc1`. */
export function preferredCodecs(): SupportedCodec[] {
  const configured = process.env.YT_PREFERRED_CODECS?.trim();
  const raw = configured && configured.length > 0 ? configured : DEFAULT_PREFERRED_CODECS;

  const codecs: SupportedCodec[] = [];
  for (const part of raw.split(",")) {
    const codec = normalizeCodec(part);
    if (isSupportedCodec(codec) && !codecs.includes(codec)) codecs.push(codec);
  }

  return codecs.length > 0 ? codecs : [...SUPPORTED_CODECS];
}

/** Si se pasa una lista ordenada, se respeta; `codec` opcional es reintento. */
function orderedCodecList(codecs?: readonly string[]): SupportedCodec[] {
  if (!codecs || codecs.length === 0) return preferredCodecs();

  const out: SupportedCodec[] = [];
  for (const part of codecs) {
    const codec = normalizeCodec(part);
    if (isSupportedCodec(codec) && !out.includes(codec)) out.push(codec);
  }

  return out.length > 0 ? out : preferredCodecs();
}

function inferCodecFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return normalizeCodec(
      parsed.searchParams.get("vcodec") ??
        parsed.searchParams.get("codec") ??
        null
    );
  } catch {
    return "unknown";
  }
}

// ─────────────────────────────────────────────
// RUTAS Y AJUSTES
// ─────────────────────────────────────────────

function cacheDir(): string {
  if (cacheDirValue) return cacheDirValue;

  const configured = process.env.YT_CACHE_DIR?.trim();
  cacheDirValue = configured
    ? path.resolve(configured)
    : path.join(PROJECT_ROOT, "youtube-cache");

  try {
    fs.mkdirSync(cacheDirValue, { recursive: true });
  } catch (err) {
    console.warn("[YouTube] No se pudo crear la caché:", (err as Error).message);
  }

  return cacheDirValue;
}

function exists(file: string): boolean {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

function ytDlpPath(): string {
  if (ytdlpValue) return ytdlpValue;

  const configured = process.env.YTDLP_PATH?.trim();
  if (configured) {
    ytdlpValue = configured;
    return configured;
  }

  const candidates = [
    path.join(os.homedir(), "lavalink-server", "yt-dlp.exe"),
    path.join(os.homedir(), "lavalink-server", "yt-dlp"),
    "yt-dlp.exe",
    "yt-dlp",
  ];

  for (const candidate of candidates) {
    const usable = path.isAbsolute(candidate) ? exists(candidate) : true;
    if (usable) {
      ytdlpValue = candidate;
      break;
    }
  }

  ytdlpValue ??= "yt-dlp";
  return ytdlpValue;
}

let cookieArgsValue: string[] | null = null;

/**
 * Cookies para yt-dlp. YouTube a veces exige sesión ("Sign in to confirm
 * you're not a bot"), sobre todo tras muchas peticiones desde una IP. Orden:
 *   1. YT_COOKIES_FILE / YTDLP_COOKIES_FILE → `--cookies <archivo>`
 *   2. `cookies.txt` en la raíz del proyecto o en `~/lavalink-server`
 *   3. YT_COOKIES_FROM_BROWSER → `--cookies-from-browser <navegador>`
 * Si no hay nada configurado, no se añade nada (comportamiento actual).
 */
function cookieArgs(): string[] {
  if (cookieArgsValue) return cookieArgsValue;

  const files = [
    process.env.YT_COOKIES_FILE?.trim(),
    process.env.YTDLP_COOKIES_FILE?.trim(),
    path.join(process.cwd(), "youtube-cache", "cookies.txt"),
    path.join(process.cwd(), "cookies.txt"),
    path.join(os.homedir(), "lavalink-server", "cookies.txt"),
  ].filter((value): value is string => Boolean(value));

  for (const file of files) {
    if (exists(file)) {
      cookieArgsValue = ["--cookies", file];
      return cookieArgsValue;
    }
  }

  const browser = process.env.YT_COOKIES_FROM_BROWSER?.trim();
  if (browser) {
    cookieArgsValue = ["--cookies-from-browser", browser];
    return cookieArgsValue;
  }

  return [];
}

let jsRuntimeArgsValue: string[] | null = null;

/**
 * YouTube exige resolver un desafío de JavaScript ("n challenge") para
 * entregar los formatos de vídeo. Sin un runtime de JS, yt-dlp solo devuelve
 * storyboards (imágenes) y ninguna URL reproducible. El bot ya corre con
 * Node, así que se usa por defecto. Configurable con YT_JS_RUNTIME
 * ("node", "deno", "bun"...) o "none" para desactivarlo.
 */
function jsRuntimeArgs(): string[] {
  if (jsRuntimeArgsValue) return jsRuntimeArgsValue;

  const configured = process.env.YT_JS_RUNTIME?.trim();
  if (configured?.toLowerCase() === "none") {
    jsRuntimeArgsValue = [];
    return jsRuntimeArgsValue;
  }

  jsRuntimeArgsValue = ["--js-runtimes", configured || "node"];
  return jsRuntimeArgsValue;
}

function maxHeight(): number {
  const value = Number(process.env.YT_MAX_HEIGHT || 720);
  if (!Number.isFinite(value)) return 720;
  return Math.min(2160, Math.max(144, Math.round(value)));
}

export function ffmpegPath(): string {
  return process.env.FFMPEG_PATH?.trim() || "ffmpeg";
}

function formatSelector(codecs?: readonly string[], streaming = false): string {
  const height = maxHeight();
  // Lista ordenada de códecs de vídeo; audio siempre prioriza mp4a/AAC.
  // `YT_PREFERRED_CODECS`, default `av01,vp09,avc1`. Se conserva `-c copy`.
  const preferred = orderedCodecList(codecs);
  // En streaming necesitamos URLs de medios directas (https). Los formatos
  // `m3u8_native` devuelven un manifiesto HLS y el proxy solo reenvía bytes,
  // así que se excluyen aquí. La descarga (`Calidad`) no los necesita.
  const direct = streaming ? "[protocol=https]" : "";
  const ordered = preferred.map(
    (codec) =>
      `bv*[height<=${height}][vcodec^=${codec}]${direct}+ba[acodec^=mp4a]${direct}`
  );

  return [
    ...ordered,
    // Respaldo final: selectores actuales SIN filtro de códec.
    `bv*[height<=${height}]${direct}+ba${direct}`,
    `b[ext=mp4]`,
    `b`,
  ].join("/");
}

// ─────────────────────────────────────────────
// EVENTOS
// ─────────────────────────────────────────────

function emit(job: YoutubeJob): void {
  const set = listeners.get(jobKey(job.videoId, job.codec));
  if (!set || set.size === 0) return;

  for (const listener of set) {
    try {
      listener(job);
    } catch {
      /* un listener roto no afecta al resto */
    }
  }
}

// ─────────────────────────────────────────────
// METADATOS Y DESCARGA
// ─────────────────────────────────────────────

interface Metadata {
  title: string;
  durationMs: number;
  live: boolean;
  /** Códec real de vídeo que reporta yt-dlp. */
  vcodec: string;
  /** Códec real de audio que reporta yt-dlp. */
  acodec?: string;
}

function readMetadata(
  videoId: string,
  codecs?: readonly string[]
): Promise<Metadata> {
  const fallback: Metadata = { title: "", durationMs: 0, live: false, vcodec: "unknown" };

  return new Promise((resolve) => {
    execFile(
      ytDlpPath(),
      [
        ...cookieArgs(),
        ...jsRuntimeArgs(),
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "--dump-single-json",
        "-f",
        formatSelector(codecs, true),
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeout: 90_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(fallback);
          return;
        }

        try {
          const data = JSON.parse(stdout) as {
            title?: string;
            duration?: number;
            is_live?: boolean;
            live_status?: string;
            vcodec?: string;
            acodec?: string;
            requested_formats?: Array<{ vcodec?: string; acodec?: string }>;
            requested_downloads?: Array<{ vcodec?: string; acodec?: string }>;
          };
          const status = String(data.live_status ?? "");
          const requested =
            data.requested_formats ?? data.requested_downloads ?? [];

          const videoFormat = requested.find(
            (f) => f.vcodec && normalizeCodec(f.vcodec) !== "unknown"
          );
          const audioFormat = requested.find(
            (f) => f.acodec && normalizeCodec(f.acodec) !== "unknown"
          );

          resolve({
            title: String(data.title ?? "").trim(),
            durationMs: Math.round(Number(data.duration ?? 0) * 1000),
            live: Boolean(data.is_live) || status === "is_live" || status === "is_upcoming",
            vcodec: normalizeCodec(
              videoFormat?.vcodec ?? data.vcodec ?? null
            ),
            acodec: normalizeCodec(
              audioFormat?.acodec ?? data.acodec ?? null
            ),
          });
        } catch {
          resolve(fallback);
        }
      }
    );
  });
}

interface YoutubeInfo {
  metadata: Metadata;
  urls: string[];
  headers?: Record<string, string>;
}

/**
 * Una sola llamada a yt-dlp (`-J`) que devuelve metadatos y URLs directas.
 * Ahorra un proceso y una petición a YouTube por vídeo (arranque más rápido).
 * Devuelve `null` si no se puede usar; entonces se cae a `-g` + metadata.
 */
function readYoutubeInfo(
  videoId: string,
  codecs?: readonly string[]
): Promise<YoutubeInfo | null> {
  return new Promise((resolve) => {
    execFile(
      ytDlpPath(),
      [
        ...cookieArgs(),
        ...jsRuntimeArgs(),
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "--dump-single-json",
        "-f",
        formatSelector(codecs, true),
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeout: 90_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }

        try {
          const data = JSON.parse(stdout) as {
            title?: string;
            duration?: number;
            is_live?: boolean;
            live_status?: string;
            vcodec?: string;
            acodec?: string;
            requested_formats?: Array<{
              vcodec?: string;
              acodec?: string;
              url?: string;
              http_headers?: Record<string, string>;
            }>;
          };

          const requested = data.requested_formats ?? [];
          const urls = requested
            .map((f) => (typeof f.url === "string" ? f.url : ""))
            .filter((url) => /^https?:\/\//i.test(url));

          if (urls.length === 0) {
            resolve(null);
            return;
          }

          const status = String(data.live_status ?? "");
          const videoFormat = requested.find(
            (f) => f.vcodec && normalizeCodec(f.vcodec) !== "unknown"
          );
          const audioFormat = requested.find(
            (f) => f.acodec && normalizeCodec(f.acodec) !== "unknown"
          );

          resolve({
            urls,
            headers: videoFormat?.http_headers
              ? { ...YOUTUBE_DEFAULT_HEADERS, ...videoFormat.http_headers }
              : undefined,
            metadata: {
              title: String(data.title ?? "").trim(),
              durationMs: Math.round(Number(data.duration ?? 0) * 1000),
              live:
                Boolean(data.is_live) ||
                status === "is_live" ||
                status === "is_upcoming",
              vcodec: normalizeCodec(videoFormat?.vcodec ?? data.vcodec ?? null),
              acodec: normalizeCodec(audioFormat?.acodec ?? data.acodec ?? null),
            },
          });
        } catch {
          resolve(null);
        }
      }
    );
  });
}

function download(
  videoId: string,
  job: YoutubeJob,
  codecs?: readonly string[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    const requestedCodec = orderedCodecList(codecs)[0] ?? "unknown";
    // La clave de caché incluye códec: no se sirve archivo viejo tras retry.
    const output = path.join(
      cacheDir(),
      `${videoId}.${codecCachePart(requestedCodec)}.%(ext)s`
    );
    const args = [
      ...cookieArgs(),
      ...jsRuntimeArgs(),
      "--no-playlist",
      "--no-warnings",
      "--newline",
      "--no-mtime",
      "--concurrent-fragments",
      "4",
      "--retries",
      "5",
      "--fragment-retries",
      "5",
      "-f",
      formatSelector(codecs),
      "--merge-output-format",
      "mp4",
      "-o",
      output,
      `https://www.youtube.com/watch?v=${videoId}`,
    ];

    const ffmpeg = process.env.FFMPEG_PATH?.trim();
    if (ffmpeg) args.unshift("--ffmpeg-location", ffmpeg);

    const child = spawn(ytDlpPath(), args, { windowsHide: true });

    let items = 0;
    let stderr = "";
    let buffer = "";

    const handleLine = (line: string): void => {
      if (line.includes("[download] Destination:")) {
        items += 1;
        return;
      }

      if (line.includes("[Merger]") || line.includes("[ffmpeg]")) {
        if (job.phase !== "merge") {
          job.phase = "merge";
          job.progress = Math.max(job.progress, 96);
          emit(job);
        }
        return;
      }

      const match = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
      if (!match || job.phase === "merge") return;

      const percent = Math.min(100, Number(match[1]));
      // yt-dlp descarga vídeo y audio por separado: la primera pista ocupa
      // el 0–75 % y la segunda el 75–96 % de la barra.
      const second = items >= 2;
      const base = second ? 75 : 0;
      const span = second ? 21 : 75;
      const next = Math.min(95, base + (percent / 100) * span);

      if (next - job.progress < 1 && job.phase === "download") return;
      job.phase = "download";
      job.progress = next;
      emit(job);
    };

    const consume = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    };

    child.stdout?.on("data", consume);
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr = (stderr + text).slice(-6_000);
      consume(chunk);
    });

    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      const tail = stderr
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(-4)
        .join(" · ");

      reject(new Error(tail || `yt-dlp terminó con código ${code}`));
    });
  });
}

function findOutput(videoId: string, codec?: string | null): string | null {
  try {
    const codecPart = codec ? codecCachePart(codec) : null;
    const prefix = codecPart ? `${videoId}.${codecPart}.` : `${videoId}.`;
    const files = fs
      .readdirSync(cacheDir(), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
      .filter((entry) => !entry.name.endsWith(".part"))
      .filter((entry) => VIDEO_EXTS.has(path.extname(entry.name).toLowerCase()))
      .map((entry) => {
        const full = path.join(cacheDir(), entry.name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          /* ignorar */
        }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);

    const mp4 = files.find((file) => file.full.toLowerCase().endsWith(".mp4"));
    return (mp4 ?? files[0])?.full ?? null;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────
// CACHÉ
// ─────────────────────────────────────────────

function cleanupCache(): void {
  try {
    const dir = cacheDir();
    const ttlHours = Math.max(1, Number(process.env.YT_CACHE_TTL_H || 12));
    const maxMb = Math.max(200, Number(process.env.YT_CACHE_MAX_MB || 3000));
    const ttlMs = ttlHours * 3_600_000;
    const maxBytes = maxMb * 1024 * 1024;
    const now = Date.now();

    const files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const full = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(full);
          return { full, name: entry.name, size: stat.size, mtime: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(
        (file): file is { full: string; name: string; size: number; mtime: number } =>
          file !== null
      )
      .sort((a, b) => b.mtime - a.mtime);

    const inUse = (name: string): boolean =>
      [...jobs.values()].some(
        (job) => job.status === "preparing" && name.startsWith(`${job.videoId}.`)
      );

    let total = 0;
    for (const file of files) {
      total += file.size;
      if (inUse(file.name)) continue;

      const expired = now - file.mtime > ttlMs;
      if (!expired && total <= maxBytes) continue;

      try {
        fs.unlinkSync(file.full);
        total -= file.size;
      } catch {
        /* archivo abierto por un cliente: se borrará en la próxima pasada */
      }
    }
  } catch {
    /* la caché nunca debe romper la Actividad */
  }
}

// ─────────────────────────────────────────────
// API PÚBLICA
// ─────────────────────────────────────────────

function start(videoId: string, key: string, codecs: readonly string[]): void {
  if (running.has(key)) return;

  const job = jobs.get(key);
  if (!job) return;

  const ordered = orderedCodecList(codecs);
  const requestedCodec = ordered[0] ?? "unknown";
  const runningKey = key;

  const promise = (async () => {
    const metadata = await readMetadata(videoId, ordered);
    if (metadata.title) job.title = metadata.title;
    if (metadata.durationMs) job.durationMs = metadata.durationMs;
    emit(job);

    if (metadata.live) {
      throw new Error("Los directos de YouTube no se pueden preparar; ábrelo en YouTube.");
    }

    await download(videoId, job, ordered);

    const file = findOutput(videoId, requestedCodec);
    if (!file) throw new Error("yt-dlp no generó ningún archivo de vídeo.");

    // Códec real (yt-dlp `vcodec`; ffprobe se usa al servir/loggear).
    job.codec = metadata.vcodec !== "unknown"
      ? metadata.vcodec
      : requestedCodec;
    job.requestedCodec = requestedCodec;
    job.file = file;
    job.status = "ready";
    job.phase = "done";
    job.progress = 100;
    console.log(`[YouTube] Listo ${videoId} → ${path.basename(file)}`);
    emit(job);
  })()
    .catch((err) => {
      job.status = "error";
      job.phase = "error";
      job.error = (err as Error).message || "No se pudo preparar el vídeo de YouTube.";
      console.warn(`[YouTube] Error con ${videoId}: ${job.error}`);
      emit(job);
    })
    .finally(() => {
      running.delete(runningKey);
      cleanupCache();
    });

  running.set(runningKey, promise);
}

export function isValidYoutubeId(videoId: string): boolean {
  return VIDEO_ID_RE.test(videoId);
}

/**
 * Devuelve el estado actual del vídeo y arranca la preparación si hace falta.
 * El listener recibe el estado inmediato y cada actualización.
 * `codecs` es lista ordenada (`orderedCodecsForGuild`); entra en clave de caché.
 */
export function prepareYoutube(
  videoId: string,
  listener: Listener,
  codecs?: readonly string[]
): { job: YoutubeJob; unsubscribe: () => void } {
  if (!isValidYoutubeId(videoId)) {
    throw new Error("ID de YouTube no válido.");
  }

  const ordered = orderedCodecList(codecs);
  const requestedCodec = ordered[0] ?? "unknown";
  const key = jobKey(videoId, requestedCodec);

  let job = jobs.get(key);

  // Archivo borrado o preparación fallida: se puede reintentar.
  if (job && job.status === "ready" && (!job.file || !exists(job.file))) {
    jobs.delete(key);
    job = undefined;
  }

  if (job && job.status === "error" && !running.has(key)) {
    jobs.delete(key);
    job = undefined;
  }

  if (!job) {
    job = {
      videoId,
      status: "preparing",
      phase: "metadata",
      progress: 0,
      title: "",
      durationMs: 0,
      file: null,
      error: null,
      codec: requestedCodec,
      requestedCodec,
    };
    jobs.set(key, job);
    start(videoId, key, ordered);
  }

  let set = listeners.get(key);
  if (!set) {
    set = new Set<Listener>();
    listeners.set(key, set);
  }
  set.add(listener);

  // Estado inmediato, ya con el listener registrado para no perder eventos.
  listener(job);

  return {
    job,
    unsubscribe: () => {
      const current = listeners.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) listeners.delete(key);
    },
  };
}

/** Archivo MP4 listo para servir, o null si aún no está preparado. */
export function youtubeFile(videoId: string, codec?: string | null): string | null {
  if (!isValidYoutubeId(videoId)) return null;

  const requestedCodec = codec ? normalizeCodec(codec) : null;
  const key = requestedCodec ? jobKey(videoId, requestedCodec) : null;

  if (key) {
    const job = jobs.get(key);
    if (job?.status === "ready" && job.file && exists(job.file)) return job.file;
  }

  const found = findOutput(videoId, requestedCodec);
  if (found) return found;

  return null;
}

/** Estado público (sin rutas del sistema) para /api/youtube/:id. */
export function youtubeStatus(videoId: string): Omit<YoutubeJob, "file"> | null {
  const job = jobs.get(videoId);
  if (!job) return null;

  return {
    videoId: job.videoId,
    status: job.status,
    phase: job.phase,
    progress: Math.round(job.progress),
    title: job.title,
    durationMs: job.durationMs,
    error: job.error,
    codec: job.codec,
    requestedCodec: job.requestedCodec,
  };
}

// ─────────────────────────────────────────────
// STREAMING (sin guardar en disco)
// ─────────────────────────────────────────────

function readStreamUrls(
  videoId: string,
  codecs?: readonly string[]
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      ytDlpPath(),
      [
        ...cookieArgs(),
        ...jsRuntimeArgs(),
        "--no-playlist",
        "--no-warnings",
        "-f",
        formatSelector(codecs, true),
        "-g",
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeout: 90_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) {
          reject(new Error("YouTube no devolvió una URL reproducible."));
          return;
        }

        const urls = String(stdout)
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => /^https?:\/\//i.test(line));

        resolve(urls);
      }
    );
  });
}

function sizeInfo(url: string): { size: number; durationSeconds: number } {
  try {
    const parsed = new URL(url);
    return {
      size: Number(parsed.searchParams.get("clen") ?? 0) || 0,
      durationSeconds: Number(parsed.searchParams.get("dur") ?? 0) || 0,
    };
  } catch {
    return { size: 0, durationSeconds: 0 };
  }
}

/**
 * URLs directas de vídeo/audio de YouTube para hacer streaming (sin disco).
 * Se cachean 20 minutos: las URLs de googlevideo caducan (~6 h).
 */
export async function resolveStreamSources(
  videoId: string,
  codecs?: readonly string[] | string
): Promise<StreamSources> {
  if (!isValidYoutubeId(videoId)) {
    throw new Error("ID de YouTube no válido.");
  }

  const ordered =
    typeof codecs === "string"
      ? orderedCodecList([codecs])
      : orderedCodecList(codecs);
  const requestedCodec = ordered[0] ?? "unknown";
  const key = sourceKey(videoId, requestedCodec);

  const cached = streamCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const pending = streamInflight.get(key);
  if (pending) return pending;

  const promise = (async (): Promise<StreamSources> => {
    // Camino rápido: una sola llamada a yt-dlp da metadatos + URLs.
    const info = await readYoutubeInfo(videoId, ordered);

    let urls: string[];
    let metadata: Metadata;

    if (info) {
      urls = info.urls;
      metadata = info.metadata;
    } else {
      [urls, metadata] = await Promise.all([
        readStreamUrls(videoId, ordered),
        readMetadata(videoId, ordered),
      ]);
    }

    if (metadata.live) {
      throw new Error(
        "Los directos de YouTube no se pueden reproducir en la Actividad; ábrelo en YouTube."
      );
    }

    const videoUrl = urls[0];
    if (!videoUrl) {
      throw new Error("No se encontró un formato de vídeo reproducible.");
    }

    const audioUrl = urls[1] ?? null;
    const video = sizeInfo(videoUrl);
    const audio = audioUrl ? sizeInfo(audioUrl) : { size: 0, durationSeconds: 0 };

    const sources: StreamSources = {
      videoId,
      videoUrl,
      audioUrl,
      videoSize: video.size,
      audioSize: audio.size,
      title: metadata.title,
      durationMs:
        metadata.durationMs ||
        Math.round(Math.max(video.durationSeconds, audio.durationSeconds) * 1000),
      expiresAt: Date.now() + 20 * 60_000,
      requestedCodec,
      headers: info?.headers,
      codec:
        metadata.vcodec !== "unknown"
          ? metadata.vcodec
          : inferCodecFromUrl(videoUrl) !== "unknown"
            ? inferCodecFromUrl(videoUrl)
            : requestedCodec,
      audioCodec: metadata.acodec ?? "unknown",
    };

    streamCache.set(key, sources);
    return sources;
  })().finally(() => streamInflight.delete(key));

  streamInflight.set(key, promise);
  return promise;
}

/** Invalida las URLs cacheadas de un vídeo (p. ej. tras un 403 de YouTube). */
export function invalidateStreamSources(videoId: string): void {
  const prefix = `${videoId}|`;
  for (const key of [...streamCache.keys()]) {
    if (key.startsWith(prefix)) streamCache.delete(key);
  }
}

// ─────────────────────────────────────────────
// TOKEN INTERNO PARA /yt-raw
// ─────────────────────────────────────────────
// /yt-raw solo lo consume ffmpeg en localhost, pero el túnel también llega a
// 127.0.0.1, así que no basta con mirar la IP. El servidor genera un secreto
// de arranque y lo inyecta aquí para firmar las URLs internas de ffmpeg.

let internalToken = "";

export function setInternalAuthToken(token: string): void {
  internalToken = token;
}

function internalAuthQuery(): string {
  return internalToken ? `&itok=${encodeURIComponent(internalToken)}` : "";
}

/**
 * Entrada de ffmpeg para una pista. Normalmente se usa el proxy local
 * (`/yt-raw`) para reescribir los rangos por sufijo. Si yt-dlp devolvió un
 * manifiesto HLS, ffmpeg lo lee directamente: el proxy solo reenvía bytes y
 * serviría el texto del `.m3u8` como si fuera vídeo.
 */
function ffmpegInput(
  sources: StreamSources,
  directUrl: string,
  localUrl: string
): { input: string; pre: string[] } {
  if (!isManifestUrl(directUrl)) return { input: localUrl, pre: [] };

  const headers = sources.headers ?? YOUTUBE_DEFAULT_HEADERS;
  const ua = headers["User-Agent"] ?? YOUTUBE_DEFAULT_HEADERS["User-Agent"];
  return { input: directUrl, pre: ["-user_agent", ua] };
}

/**
 * Lanza ffmpeg para remuxear (sin recodificar) desde `startSeconds` a MP4
 * fragmentado por stdout. Lee de nuestro proxy local (/yt-raw) porque
 * googlevideo rechaza las peticiones de rango por sufijo que hace ffmpeg
 * al abrir/seekear un MP4 fragmentado.
 */
export function spawnStreamProcess(
  sources: StreamSources,
  startSeconds: number,
  localBase: string
): ChildProcess {
  const seek = String(Math.max(0, Math.floor(startSeconds)));
  const base = localBase.replace(/\/+$/, "");
  const codecQuery = `?codec=${encodeURIComponent(sources.requestedCodec ?? sources.codec ?? "unknown")}${internalAuthQuery()}`;

  const video = ffmpegInput(
    sources,
    sources.videoUrl,
    `${base}/yt-raw/${sources.videoId}/v${codecQuery}`
  );

  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    ...video.pre,
    "-ss",
    seek,
    "-i",
    video.input,
  ];

  if (sources.audioUrl) {
    const audio = ffmpegInput(
      sources,
      sources.audioUrl,
      `${base}/yt-raw/${sources.videoId}/a${codecQuery}`
    );
    args.push(...audio.pre, "-ss", seek, "-i", audio.input);
  }

  args.push("-map", "0:v:0");
  if (sources.audioUrl) args.push("-map", "1:a:0");
  args.push(
    "-c",
    "copy",
    "-movflags",
    "frag_keyframe+empty_moov+default_base_moof",
    "-f",
    "mp4",
    "pipe:1"
  );

  return spawn(ffmpegPath(), args, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// ─────────────────────────────────────────────
// BUFFER EN RAM (MP4 normal, sin caché en disco)
// ─────────────────────────────────────────────
// El MP4 fragmentado por stdout no tiene longitud conocida y algunos
// navegadores (Electron de Discord) se atascan al reproducirlo. Para los
// vídeos que caben en el límite montamos un MP4 normal con `faststart` y lo
// servimos desde memoria con Content-Length y Range: se comporta como un
// archivo local (seek nativo). El temporal se borra en cuanto se lee.

export interface BufferedYoutube {
  videoId: string;
  buffer: Buffer;
  title: string;
  durationMs: number;
  createdAt: number;
  expiresAt: number;
  /** Códec real del archivo (`ffprobe` si está, si no `vcodec` de yt-dlp). */
  codec: string;
  /** Códec pedido (`av01`/`vp09`/`avc1`). */
  requestedCodec?: string;
  /** Códec real de audio si se conoce. */
  audioCodec?: string;
}

const buffered = new Map<string, BufferedYoutube>();
const bufferedInflight = new Map<string, Promise<BufferedYoutube | null>>();

function envMegabytes(name: string, fallbackMb: number): number {
  const value = Number(process.env[name]);
  const mb = Number.isFinite(value) && value > 0 ? value : fallbackMb;
  return Math.min(4096, mb) * 1024 * 1024;
}

/** Tamaño máximo (bytes) de un vídeo para servirlo desde RAM. */
export function bufferMaxBytes(): number {
  return envMegabytes("YT_BUFFER_MAX_MB", 150);
}

function bufferTotalBytes(): number {
  return envMegabytes("YT_BUFFER_TOTAL_MB", 300);
}

function bufferTtlMs(): number {
  const minutes = Number(process.env.YT_BUFFER_TTL_MIN ?? 30);
  const valid = Number.isFinite(minutes) && minutes > 0 ? Math.min(240, minutes) : 30;
  return valid * 60_000;
}

/**
 * Tiempo máximo que estamos dispuestos a esperar a que se monte el MP4 en
 * RAM. Si YouTube entrega el vídeo muy despacio, es mejor caer al streaming
 * fragmentado (empieza a reproducir al instante) que dejar al usuario
 * esperando minutos delante de la barra de progreso.
 */
function bufferWaitMs(): number {
  const seconds = Number(process.env.YT_BUFFER_WAIT_SECONDS ?? 10);
  const valid =
    Number.isFinite(seconds) && seconds > 0 ? Math.min(120, seconds) : 10;
  return valid * 1000;
}

/**
 * Tiempo máximo real que puede tardar el remux a RAM. Es independiente de
 * `YT_BUFFER_WAIT_SECONDS` (que decide cuánto espera el arranque rápido): el
 * buffer puede seguir construyéndose en segundo plano para el siguiente
 * espectador o para un seek.
 */
function remuxTimeoutMs(): number {
  const seconds = Number(process.env.YT_REMUX_TIMEOUT_SECONDS ?? 240);
  const valid =
    Number.isFinite(seconds) && seconds > 0 ? Math.min(900, seconds) : 240;
  return Math.max(bufferWaitMs(), valid * 1000);
}

function bufferedTotalBytes(): number {
  let total = 0;
  for (const entry of buffered.values()) total += entry.buffer.length;
  return total;
}

/** Clave RAM incluye códec: reintento no sirve buffer viejo. */
function memKey(videoId: string, codec?: string | null): string {
  return `${videoId}|${normalizeCodec(codec ?? "unknown")}`;
}

function touchBuffered(key: string): BufferedYoutube | null {
  const entry = buffered.get(key);
  if (!entry) return null;

  if (entry.expiresAt <= Date.now()) {
    buffered.delete(key);
    return null;
  }

  // Reinsertar mantiene el orden LRU del Map.
  buffered.delete(key);
  buffered.set(key, entry);
  return entry;
}

function evictBuffered(needed: number): void {
  const now = Date.now();
  for (const [id, entry] of buffered) {
    if (entry.expiresAt <= now) buffered.delete(id);
  }

  const limit = bufferTotalBytes();
  while (buffered.size > 0 && bufferedTotalBytes() + needed > limit) {
    const oldest = buffered.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    buffered.delete(oldest);
  }
}

/** Borra el temporal; en Windows reintenta si ffmpeg a�n lo tiene abierto. */
function removeDirSoon(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  } catch {
    /* ffmpeg puede seguir cerrando el archivo */
  }

  const retry = setTimeout(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* el SO lo limpiar� */
    }
  }, 3000);
  retry.unref?.();
}

function remuxToFile(
  sources: StreamSources,
  localBase: string,
  output: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const base = localBase.replace(/\/+$/, "");
    const codecQuery = `?codec=${encodeURIComponent(sources.requestedCodec ?? sources.codec ?? "unknown")}${internalAuthQuery()}`;

    const video = ffmpegInput(
      sources,
      sources.videoUrl,
      `${base}/yt-raw/${sources.videoId}/v${codecQuery}`
    );
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      ...video.pre,
      "-i",
      video.input,
    ];

    if (sources.audioUrl) {
      const audio = ffmpegInput(
        sources,
        sources.audioUrl,
        `${base}/yt-raw/${sources.videoId}/a${codecQuery}`
      );
      args.push(...audio.pre, "-i", audio.input);
    }

    args.push("-map", "0:v:0");
    if (sources.audioUrl) args.push("-map", "1:a:0");
    args.push(
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "-f",
      "mp4",
      "-progress",
      "pipe:1",
      "-nostats",
      "-y",
      output
    );

    const child = spawn(ffmpegPath(), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    let pendingLine = "";
    let settled = false;
    let timeout: NodeJS.Timeout | null = null;
    let onAbort: (() => void) | null = null;

    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);

      if (err) {
        try {
          child.kill();
        } catch {
          /* el proceso ya terminó */
        }
        reject(err);
        return;
      }

      resolve();
    };

    if (signal) {
      onAbort = () => finish(new Error("Preparación del vídeo cancelada."));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const durationSeconds =
      sources.durationMs > 0 ? sources.durationMs / 1000 : 0;

    timeout = setTimeout(() => {
      finish(
        new Error(
          "El vídeo tarda demasiado en prepararse; se reproduce en streaming."
        )
      );
    }, remuxTimeoutMs());
    timeout.unref?.();

    child.stdout?.on("data", (chunk) => {
      pendingLine += chunk.toString("utf8");
      const lines = pendingLine.split(/\r?\n/);
      pendingLine = lines.pop() ?? "";

      for (const line of lines) {
        // ffmpeg emite out_time_us (y un out_time_ms heredado que en realidad
        // también son microsegundos). Usamos solo el primero para no duplicar.
        const match = /^out_time_us=(\d+)$/.exec(line.trim());
        if (!match || !onProgress || durationSeconds <= 0) continue;

        const seconds = Number(match[1]) / 1_000_000;
        onProgress(Math.max(0, Math.min(100, (seconds / durationSeconds) * 100)));
      }
    });

    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4000);
    });

    child.on("error", (err) => {
      finish(err);
    });

    child.on("close", (code) => {
      if (settled) return;

      if (code === 0) {
        finish();
        return;
      }

      finish(new Error(`ffmpeg terminó con ${code}: ${stderr.slice(-300)}`));
    });
  });
}

/** ffprobe si está disponible; si no, quien llama usa `vcodec` de yt-dlp. */
export function ffprobePath(): string {
  const configured = process.env.FFPROBE_PATH?.trim();
  if (configured) return configured;

  const ffmpeg = process.env.FFMPEG_PATH?.trim();
  if (ffmpeg) {
    const dir = path.dirname(ffmpeg);
    const exe = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
    const candidate = path.join(dir, exe);
    if (exists(candidate)) return candidate;
  }

  return process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
}

export function probeActualCodec(file: string): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(
        ffprobePath(),
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=codec_name",
          "-of",
          "default=noprint_wrappers=1:nokey=1",
          file,
        ],
        { timeout: 5_000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolve("unknown");
            return;
          }
          resolve(normalizeCodec(String(stdout).trim()));
        }
      );
    } catch {
      resolve("unknown");
    }
  });
}

/**
 * Remuxea el vídeo completo a un MP4 normal en memoria (sin caché en disco).
 * Devuelve `null` si el vídeo es demasiado grande para el límite configurado;
 * en ese caso el llamador debe usar el streaming fragmentado.
 */
export async function getBufferedYoutube(
  videoId: string,
  localBase: string,
  onProgress?: (percent: number) => void,
  codecs?: readonly string[] | string,
  signal?: AbortSignal
): Promise<BufferedYoutube | null> {
  if (!isValidYoutubeId(videoId)) {
    throw new Error("ID de YouTube no válido.");
  }
  if (signal?.aborted) return null;

  const ordered =
    typeof codecs === "string"
      ? orderedCodecList([codecs])
      : orderedCodecList(codecs);
  const requestedCodec = ordered[0] ?? "unknown";
  const key = memKey(videoId, requestedCodec);

  const cached = touchBuffered(key);
  if (cached) return cached;

  const pending = bufferedInflight.get(key);
  if (pending) return pending;

  const promise = (async (): Promise<BufferedYoutube | null> => {
    const sources = await resolveStreamSources(videoId, ordered);
    if (signal?.aborted) return null;

    const maxBytes = bufferMaxBytes();
    const declared = sources.videoSize + sources.audioSize;
    if (declared > maxBytes) return null;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiko-yt-"));
    const output = path.join(dir, `${videoId}.mp4`);

    try {
      await remuxToFile(sources, localBase, output, onProgress, signal);
      if (signal?.aborted) return null;

      const size = fs.statSync(output).size;
      if (size <= 0 || size > maxBytes) return null;

      evictBuffered(size);
      if (bufferedTotalBytes() + size > bufferTotalBytes()) return null;

      // Códec real: ffprobe si está disponible; si no, `vcodec` de yt-dlp.
      const actual = await probeActualCodec(output);
      const entry: BufferedYoutube = {
        videoId,
        buffer: fs.readFileSync(output),
        title: sources.title,
        durationMs: sources.durationMs,
        createdAt: Date.now(),
        expiresAt: Date.now() + bufferTtlMs(),
        codec: actual !== "unknown" ? actual : sources.codec,
        requestedCodec,
        audioCodec: sources.audioCodec,
      };

      buffered.set(key, entry);
      return entry;
    } finally {
      removeDirSoon(dir);
    }
  })().finally(() => bufferedInflight.delete(key));

  bufferedInflight.set(key, promise);
  return promise;
}

