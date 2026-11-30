// ─────────────────────────────────────────────
// YOUTUBE → MP4 LOCAL (yt-dlp + ffmpeg)
// ─────────────────────────────────────────────
// Discord bloquea el iframe de YouTube dentro de la Actividad (el embed
// queda en blanco). Por eso NO embebemos nada: el servidor descarga el
// vídeo con yt-dlp, lo mezcla a MP4 con ffmpeg y lo sirve en /yt/:id con
// soporte de Range. El cliente usa el mismo reproductor que el anime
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

function maxHeight(): number {
  const value = Number(process.env.YT_MAX_HEIGHT || 720);
  if (!Number.isFinite(value)) return 720;
  return Math.min(2160, Math.max(144, Math.round(value)));
}

export function ffmpegPath(): string {
  return process.env.FFMPEG_PATH?.trim() || "ffmpeg";
}

function formatSelector(): string {
  const height = maxHeight();
  // 1) H.264 + AAC (máxima compatibilidad con Chromium).
  // 2) Cualquier códec con la resolución pedida.
  // 3) Lo mejor disponible.
  return [
    `bv*[height<=${height}][vcodec^=avc1]+ba[acodec^=mp4a]`,
    `bv*[height<=${height}]+ba`,
    `b[ext=mp4]`,
    `b`,
  ].join("/");
}

// ─────────────────────────────────────────────
// EVENTOS
// ─────────────────────────────────────────────

function emit(job: YoutubeJob): void {
  const set = listeners.get(job.videoId);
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
}

function readMetadata(videoId: string): Promise<Metadata> {
  return new Promise((resolve) => {
    execFile(
      ytDlpPath(),
      [
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "--dump-single-json",
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeout: 90_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({ title: "", durationMs: 0, live: false });
          return;
        }

        try {
          const data = JSON.parse(stdout) as {
            title?: string;
            duration?: number;
            is_live?: boolean;
            live_status?: string;
          };
          const status = String(data.live_status ?? "");
          resolve({
            title: String(data.title ?? "").trim(),
            durationMs: Math.round(Number(data.duration ?? 0) * 1000),
            live: Boolean(data.is_live) || status === "is_live" || status === "is_upcoming",
          });
        } catch {
          resolve({ title: "", durationMs: 0, live: false });
        }
      }
    );
  });
}

function download(videoId: string, job: YoutubeJob): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = path.join(cacheDir(), `${videoId}.%(ext)s`);
    const args = [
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
      formatSelector(),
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

function findOutput(videoId: string): string | null {
  try {
    const files = fs
      .readdirSync(cacheDir(), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith(`${videoId}.`))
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

function start(videoId: string): void {
  if (running.has(videoId)) return;

  const job = jobs.get(videoId);
  if (!job) return;

  const promise = (async () => {
    const metadata = await readMetadata(videoId);
    if (metadata.title) job.title = metadata.title;
    if (metadata.durationMs) job.durationMs = metadata.durationMs;
    emit(job);

    if (metadata.live) {
      throw new Error("Los directos de YouTube no se pueden preparar; ábrelo en YouTube.");
    }

    await download(videoId, job);

    const file = findOutput(videoId);
    if (!file) throw new Error("yt-dlp no generó ningún archivo de vídeo.");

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
      running.delete(videoId);
      cleanupCache();
    });

  running.set(videoId, promise);
}

export function isValidYoutubeId(videoId: string): boolean {
  return VIDEO_ID_RE.test(videoId);
}

/**
 * Devuelve el estado actual del vídeo y arranca la preparación si hace falta.
 * El listener recibe el estado inmediato y cada actualización.
 */
export function prepareYoutube(
  videoId: string,
  listener: Listener
): { job: YoutubeJob; unsubscribe: () => void } {
  if (!isValidYoutubeId(videoId)) {
    throw new Error("ID de YouTube no válido.");
  }

  let job = jobs.get(videoId);

  // Archivo borrado o preparación fallida: se puede reintentar.
  if (job && job.status === "ready" && (!job.file || !exists(job.file))) {
    jobs.delete(videoId);
    job = undefined;
  }

  if (job && job.status === "error" && !running.has(videoId)) {
    jobs.delete(videoId);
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
    };
    jobs.set(videoId, job);
    start(videoId);
  }

  let set = listeners.get(videoId);
  if (!set) {
    set = new Set<Listener>();
    listeners.set(videoId, set);
  }
  set.add(listener);

  // Estado inmediato, ya con el listener registrado para no perder eventos.
  listener(job);

  return {
    job,
    unsubscribe: () => {
      const current = listeners.get(videoId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) listeners.delete(videoId);
    },
  };
}

/** Archivo MP4 listo para servir, o null si aún no está preparado. */
export function youtubeFile(videoId: string): string | null {
  if (!isValidYoutubeId(videoId)) return null;

  const job = jobs.get(videoId);
  if (job?.status === "ready" && job.file && exists(job.file)) return job.file;

  const found = findOutput(videoId);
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
  };
}

// ─────────────────────────────────────────────
// STREAMING (sin guardar en disco)
// ─────────────────────────────────────────────

function readStreamUrls(videoId: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      ytDlpPath(),
      [
        "--no-playlist",
        "--no-warnings",
        "-f",
        formatSelector(),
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
export async function resolveStreamSources(videoId: string): Promise<StreamSources> {
  if (!isValidYoutubeId(videoId)) {
    throw new Error("ID de YouTube no válido.");
  }

  const cached = streamCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const pending = streamInflight.get(videoId);
  if (pending) return pending;

  const promise = (async (): Promise<StreamSources> => {
    const [urls, metadata] = await Promise.all([
      readStreamUrls(videoId),
      readMetadata(videoId),
    ]);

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
    };

    streamCache.set(videoId, sources);
    return sources;
  })().finally(() => streamInflight.delete(videoId));

  streamInflight.set(videoId, promise);
  return promise;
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

  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-ss",
    seek,
    "-i",
    `${base}/yt-raw/${sources.videoId}/v`,
  ];

  if (sources.audioUrl) {
    args.push("-ss", seek, "-i", `${base}/yt-raw/${sources.videoId}/a`);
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

function bufferedTotalBytes(): number {
  let total = 0;
  for (const entry of buffered.values()) total += entry.buffer.length;
  return total;
}

function touchBuffered(videoId: string): BufferedYoutube | null {
  const entry = buffered.get(videoId);
  if (!entry) return null;

  if (entry.expiresAt <= Date.now()) {
    buffered.delete(videoId);
    return null;
  }

  // Reinsertar mantiene el orden LRU del Map.
  buffered.delete(videoId);
  buffered.set(videoId, entry);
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
  onProgress?: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const base = localBase.replace(/\/+$/, "");
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-i",
      `${base}/yt-raw/${sources.videoId}/v`,
    ];

    if (sources.audioUrl) {
      args.push("-i", `${base}/yt-raw/${sources.videoId}/a`);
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

    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }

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

    const durationSeconds =
      sources.durationMs > 0 ? sources.durationMs / 1000 : 0;

    timeout = setTimeout(() => {
      finish(
        new Error(
          "El vídeo tarda demasiado en prepararse; se reproduce en streaming."
        )
      );
    }, bufferWaitMs());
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

/**
 * Remuxea el vídeo completo a un MP4 normal en memoria (sin caché en disco).
 * Devuelve `null` si el vídeo es demasiado grande para el límite configurado;
 * en ese caso el llamador debe usar el streaming fragmentado.
 */
export async function getBufferedYoutube(
  videoId: string,
  localBase: string,
  onProgress?: (percent: number) => void
): Promise<BufferedYoutube | null> {
  if (!isValidYoutubeId(videoId)) {
    throw new Error("ID de YouTube no válido.");
  }

  const cached = touchBuffered(videoId);
  if (cached) return cached;

  const pending = bufferedInflight.get(videoId);
  if (pending) return pending;

  const promise = (async (): Promise<BufferedYoutube | null> => {
    const sources = await resolveStreamSources(videoId);

    const maxBytes = bufferMaxBytes();
    const declared = sources.videoSize + sources.audioSize;
    if (declared > maxBytes) return null;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiko-yt-"));
    const output = path.join(dir, `${videoId}.mp4`);

    try {
      await remuxToFile(sources, localBase, output, onProgress);

      const size = fs.statSync(output).size;
      if (size <= 0 || size > maxBytes) return null;

      evictBuffered(size);
      if (bufferedTotalBytes() + size > bufferTotalBytes()) return null;

      const entry: BufferedYoutube = {
        videoId,
        buffer: fs.readFileSync(output),
        title: sources.title,
        durationMs: sources.durationMs,
        createdAt: Date.now(),
        expiresAt: Date.now() + bufferTtlMs(),
      };

      buffered.set(videoId, entry);
      return entry;
    } finally {
      removeDirSoon(dir);
    }
  })().finally(() => bufferedInflight.delete(videoId));

  bufferedInflight.set(videoId, promise);
  return promise;
}

