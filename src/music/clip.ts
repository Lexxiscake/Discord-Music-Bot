import {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
} from "discord.js";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import os from "os";
import path from "path";

const execFileAsync = promisify(execFile);

const CLIP_COOLDOWN_MS = 20_000;
const clipCooldowns = new Map<string, number>();

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MIN_DURATION = 3;
const MAX_DURATION = 60;
const MAX_GIF_DURATION = 10;

type ClipFormat = "video" | "gif";

// De mejor a peor calidad. Se prueba en orden hasta que el GIF quepa en 8 MB.
const GIF_QUALITY_STEPS = [
  { width: 480, fps: 15, colors: 128 },
  { width: 360, fps: 12, colors: 128 },
  { width: 320, fps: 10, colors: 96 },
  { width: 240, fps: 10, colors: 64 },
] as const;

const ALLOWED_HOSTS = [
  "youtube.com",
  "youtu.be",
  "vimeo.com",
  "twitch.tv",
  "kick.com",
  "twitter.com",
  "x.com",
];

export const clipCommandDefinition = new SlashCommandBuilder()
  .setName("clip")
  .setDescription("Recorta un video y mándalo en el chat 🎬")
  .addStringOption((opt) =>
    opt
      .setName("url")
      .setDescription("URL del video (YouTube, Vimeo, Twitch...)")
      .setRequired(true)
  )
  .addStringOption((opt) =>
    opt
      .setName("inicio")
      .setDescription("Inicio en segundos o mm:ss (ej: 45 o 1:30). Por defecto 0")
      .setRequired(false)
  )
  .addStringOption((opt) =>
    opt
      .setName("fin")
      .setDescription("Fin en segundos o mm:ss (ej: 4:00). Alternativa a duracion")
      .setRequired(false)
  )
  .addIntegerOption((opt) =>
    opt
      .setName("duracion")
      .setDescription("Duración en segundos (3-60). Si usas fin, se ignora")
      .setRequired(false)
      .setMinValue(MIN_DURATION)
      .setMaxValue(MAX_DURATION)
  )
  .addStringOption((opt) =>
    opt
      .setName("formato")
      .setDescription("Salida: video MP4 con audio o GIF sin audio. Por defecto video")
      .setRequired(false)
      .addChoices(
        { name: "🎬 Video MP4 (con audio)", value: "video" },
        { name: "🖼️ GIF (sin audio, en bucle)", value: "gif" }
      )
  )
  .toJSON();

interface ClipOptions {
  url: string;
  start: number;
  duration: number;
  format?: ClipFormat;
}

interface ClipResult {
  filePath: string;
  bytes: number;
  extension: "mp4" | "gif";
  cleanup: () => Promise<void>;
}

export function parseTimestamp(raw: string | null | undefined): number | null {
  if (!raw || !raw.trim()) return 0;
  const value = raw.trim();

  if (/^\d+(\.\d+)?$/.test(value)) return Math.floor(Number(value));

  const parts = value.split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function formatTimestamp(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function isAllowedUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return ALLOWED_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function resolveYtDlp(): string {
  const custom = process.env.YTDLP_PATH;
  if (custom && fs.existsSync(custom)) return custom;

  const bundled = path.join(
    os.homedir(),
    "lavalink-server",
    process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp"
  );
  if (fs.existsSync(bundled)) return bundled;

  return "yt-dlp";
}

function resolveFfmpeg(): string {
  return process.env.FFMPEG_PATH || "ffmpeg";
}

async function compressClip(input: string, output: string, quality: "medium" | "low"): Promise<void> {
  const scale = quality === "medium" ? "scale=-2:360" : "scale=-2:240";
  const crf = quality === "medium" ? "30" : "34";
  const audioBitrate = quality === "medium" ? "96k" : "64k";

  await execFileAsync(
    resolveFfmpeg(),
    [
      "-y",
      "-i",
      input,
      "-vf",
      scale,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      crf,
      "-c:a",
      "aac",
      "-b:a",
      audioBitrate,
      "-movflags",
      "+faststart",
      output,
    ],
    { timeout: 90_000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }
  );
}

async function convertToGif(
  input: string,
  output: string,
  step: (typeof GIF_QUALITY_STEPS)[number]
): Promise<void> {
  const filter =
    `fps=${step.fps},scale=${step.width}:-1:flags=lanczos,split[s0][s1];` +
    `[s0]palettegen=max_colors=${step.colors}:stats_mode=diff[p];` +
    `[s1][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;

  await execFileAsync(
    resolveFfmpeg(),
    [
      "-y",
      "-i",
      input,
      "-an",
      "-vf",
      filter,
      "-loop",
      "0",
      output,
    ],
    { timeout: 120_000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }
  );
}

async function buildGif(
  input: string,
  dir: string
): Promise<{ filePath: string; bytes: number }> {
  for (const step of GIF_QUALITY_STEPS) {
    const output = path.join(dir, `clip-${step.width}p.gif`);
    await convertToGif(input, output, step);

    const bytes = (await fs.promises.stat(output)).size;
    if (bytes <= MAX_UPLOAD_BYTES) {
      return { filePath: output, bytes };
    }

    await fs.promises.rm(output, { force: true }).catch(() => null);
  }

  throw new Error(
    "El GIF pesa demasiado incluso con la calidad mínima. Prueba con menos segundos."
  );
}

export async function createClip(options: ClipOptions): Promise<ClipResult> {
  const format = options.format ?? "video";
  if (format === "gif" && options.duration > MAX_GIF_DURATION) {
    throw new Error(`Un GIF no puede durar más de ${MAX_GIF_DURATION} segundos.`);
  }

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "aiko-clip-"));
  const cleanup = async () => {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => null);
  };

  try {
    const start = Math.max(0, options.start);
    const end = start + options.duration;
    const outputTemplate = path.join(dir, "clip.%(ext)s");

    const args = [
      "--no-playlist",
      "--no-warnings",
      "--no-progress",
      "--no-part",
      "--socket-timeout",
      "15",
      "--retries",
      "2",
      "-f",
      "bv*[vcodec^=avc1][height<=480]+ba/b[height<=480]/b",
      "--download-sections",
      `*${start}-${end}`,
      "--force-keyframes-at-cuts",
      "--remux-video",
      "mp4",
      "-o",
      outputTemplate,
    ];

    const cookies = path.join(process.cwd(), "youtube-cache", "cookies.txt");
    if (fs.existsSync(cookies)) args.push("--cookies", cookies);

    if (process.env.FFMPEG_PATH) {
      args.push("--ffmpeg-location", path.dirname(process.env.FFMPEG_PATH));
    }

    args.push(options.url);

    await execFileAsync(resolveYtDlp(), args, {
      timeout: 240_000,
      windowsHide: true,
      maxBuffer: 50 * 1024 * 1024,
    });

    let filePath = path.join(dir, "clip.mp4");
    if (!fs.existsSync(filePath)) {
      const files = await fs.promises.readdir(dir);
      const video = files.find((name) => /\.(mp4|webm|mkv|mov)$/i.test(name));
      if (!video) throw new Error("No se generó ningún archivo de video.");
      filePath = path.join(dir, video);
    }

    let bytes = (await fs.promises.stat(filePath)).size;

    if (format === "gif") {
      const gif = await buildGif(filePath, dir);
      return { ...gif, extension: "gif", cleanup };
    }

    if (bytes > MAX_UPLOAD_BYTES) {
      const compressed = path.join(dir, "clip-small.mp4");
      await compressClip(filePath, compressed, "medium");
      filePath = compressed;
      bytes = (await fs.promises.stat(filePath)).size;
    }

    if (bytes > MAX_UPLOAD_BYTES) {
      const compressed = path.join(dir, "clip-smaller.mp4");
      await compressClip(filePath, compressed, "low");
      filePath = compressed;
      bytes = (await fs.promises.stat(filePath)).size;
    }

    if (bytes > MAX_UPLOAD_BYTES) {
      throw new Error("El clip pesa demasiado incluso después de comprimirlo.");
    }

    return { filePath, bytes, extension: "mp4", cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export async function handleClipCommand(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  const url = interaction.options.getString("url", true).trim();
  const start = parseTimestamp(interaction.options.getString("inicio"));
  const finRaw = interaction.options.getString("fin");
  const format = (interaction.options.getString("formato") ?? "video") as ClipFormat;
  const maxDuration = format === "gif" ? MAX_GIF_DURATION : MAX_DURATION;

  if (start === null) {
    await interaction.reply({
      content: "❌ Inicio inválido. Usa segundos (`45`) o `mm:ss` (`1:30`).",
      ephemeral: true,
    });
    return;
  }

  let duration =
    interaction.options.getInteger("duracion") ?? (format === "gif" ? 6 : 10);

  if (finRaw && finRaw.trim()) {
    const fin = parseTimestamp(finRaw);
    if (fin === null) {
      await interaction.reply({
        content: "❌ Fin inválido. Usa segundos (`240`) o `mm:ss` (`4:00`).",
        ephemeral: true,
      });
      return;
    }

    if (fin <= start) {
      await interaction.reply({
        content: "❌ El fin debe ser mayor que el inicio.",
        ephemeral: true,
      });
      return;
    }

    duration = fin - start;
  }

  if (!isAllowedUrl(url)) {
    await interaction.reply({
      content:
        "❌ Enlace no permitido. Usa YouTube, Vimeo, Twitch, Kick, Twitter/X o similar.",
      ephemeral: true,
    });
    return;
  }

  if (duration < MIN_DURATION || duration > maxDuration) {
    const what = format === "gif" ? "El GIF" : "El clip";
    const extra =
      format === "gif"
        ? " Los GIFs pesan mucho, por eso duran menos que un video."
        : "";
    await interaction.reply({
      content: `❌ ${what} debe durar entre ${MIN_DURATION} y ${maxDuration} segundos.${extra}`,
      ephemeral: true,
    });
    return;
  }

  const now = Date.now();
  const last = clipCooldowns.get(interaction.user.id) ?? 0;
  if (now - last < CLIP_COOLDOWN_MS) {
    const remaining = Math.ceil((CLIP_COOLDOWN_MS - (now - last)) / 1000);
    await interaction.reply({
      content: `⏳ Espera **${remaining}s** antes de crear otro clip.`,
      ephemeral: true,
    });
    return;
  }
  clipCooldowns.set(interaction.user.id, now);

  await interaction.deferReply();
  const kind = format === "gif" ? "GIF" : "clip";
  await interaction.editReply(
    `🎬 Preparando un ${kind} de **${duration}s** desde **${formatTimestamp(start)}**...`
  );

  try {
    const clip = await createClip({ url, start, duration, format });

    try {
      const label = format === "gif" ? "🖼️ **GIF listo**" : "🎬 **Clip listo**";
      await interaction.editReply({
        content: [
          `${label} · ${formatTimestamp(start)} → ${formatTimestamp(start + duration)}`,
          `<${url}>`,
        ].join("\n"),
        files: [{ attachment: clip.filePath, name: `aiko-clip.${clip.extension}` }],
      });
    } finally {
      await clip.cleanup();
    }
  } catch (err: any) {
    console.error("[Clip] No se pudo crear el clip:", err?.stderr || err?.message || err);
    const hint =
      format === "gif"
        ? "Si el GIF es muy largo, prueba con menos segundos."
        : "Revisa que el video sea público y que el inicio esté dentro del video.";
    await interaction.editReply({
      content: `❌ No pude crear el ${kind}. ${hint}`,
    });
  }
}
