// ─────────────────────────────────────────────
// BIBLIOTECA DE ANIME (archivos locales)
// ─────────────────────────────────────────────
// Escanea ANIME_DIR (por defecto ~/Downloads/ANIME).
// Cada subcarpeta es un anime; cada vídeo dentro es un episodio.
// Los vídeos sueltos en la raíz se agrupan en "Vídeos sueltos".
//
// El cliente NUNCA recibe rutas del sistema: solo ids y una URL /media/...

import fs from "fs";
import path from "path";
import os from "os";

export interface EpisodeEntry {
  id: string;
  title: string;
  file: string;
  size: number;
  mime: string;
  number: number | null;
}

export interface AnimeEntry {
  id: string;
  title: string;
  episodes: EpisodeEntry[];
}

export interface PublicEpisode {
  id: string;
  title: string;
  number: number | null;
  size: number;
  src: string;
}

export interface PublicAnime {
  id: string;
  title: string;
  episodes: PublicEpisode[];
}

const VIDEO_EXTS = new Set([".mp4", ".webm", ".m4v", ".mov", ".mkv", ".ogv"]);
const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".ogv": "video/ogg",
};

const CACHE_MS = 30_000;
let cache: { at: number; animes: AnimeEntry[] } | null = null;

export function mediaRoot(): string {
  const configured = process.env.ANIME_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(os.homedir(), "Downloads", "ANIME");
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────

function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";
}

function prettyName(value: string): string {
  return value
    .replace(/[_]+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/(^|\s)([a-z0-9áéíóúñ])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

function episodeTitle(fileName: string): { title: string; number: number | null } {
  const base = path.parse(fileName).name.trim();
  const match = base.match(/^(\d+)\s*(.*)$/);

  if (match) {
    const number = Number(match[1]);
    const suffix = match[2].trim();
    return {
      title: suffix ? `Episodio ${number} (${suffix.toUpperCase()})` : `Episodio ${number}`,
      number,
    };
  }

  return { title: prettyName(base), number: null };
}

function listVideoFiles(dir: string): fs.Dirent[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase()))
    .filter((e) => !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true, sensitivity: "base" }));
}

function buildEpisodes(dir: string, dirName: string): EpisodeEntry[] {
  const files = listVideoFiles(dir);
  const used = new Map<string, number>();
  const episodes: EpisodeEntry[] = [];

  for (const file of files) {
    const absolute = path.join(dir, file.name);
    const { title, number } = episodeTitle(file.name);

    let id = slugify(path.parse(file.name).name);
    const seen = used.get(id) ?? 0;
    used.set(id, seen + 1);
    if (seen > 0) id = `${id}-${seen + 1}`;

    let size = 0;
    try { size = fs.statSync(absolute).size; } catch { /* ignorar */ }

    episodes.push({
      id,
      title,
      file: absolute,
      size,
      mime: MIME_BY_EXT[path.extname(file.name).toLowerCase()] ?? "application/octet-stream",
      number,
    });
  }

  // Si no hay episodios con número, no hay nada que ordenar de otra forma.
  void dirName;
  return episodes;
}

// ─────────────────────────────────────────────
// ESCANEO
// ─────────────────────────────────────────────

export function scanLibrary(force = false): AnimeEntry[] {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) {
    return cache.animes;
  }

  const root = mediaRoot();
  const animes: AnimeEntry[] = [];
  const usedAnimeIds = new Map<string, number>();

  let dirEntries: fs.Dirent[] = [];
  try {
    dirEntries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    console.warn(`[Anime] No se pudo leer ${root}:`, (err as Error).message);
    cache = { at: Date.now(), animes: [] };
    return animes;
  }

  const directories = dirEntries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true, sensitivity: "base" }));

  for (const dir of directories) {
    const title = prettyName(dir.name);
    const episodes = buildEpisodes(path.join(root, dir.name), dir.name);
    if (episodes.length === 0) continue;

    let id = slugify(title);
    const seen = usedAnimeIds.get(id) ?? 0;
    usedAnimeIds.set(id, seen + 1);
    if (seen > 0) id = `${id}-${seen + 1}`;

    animes.push({ id, title, episodes });
  }

  // Vídeos sueltos en la raíz de ANIME
  const loose = buildEpisodes(root, "sueltos");
  if (loose.length > 0) {
    animes.push({ id: "videos-sueltos", title: "Vídeos sueltos", episodes: loose });
  }

  cache = { at: Date.now(), animes };
  return animes;
}

export function getEpisode(animeId: string, episodeId: string): EpisodeEntry | null {
  const anime = scanLibrary().find((a) => a.id === animeId);
  if (!anime) return null;
  return anime.episodes.find((e) => e.id === episodeId) ?? null;
}

export function publicLibrary(): PublicAnime[] {
  return scanLibrary().map((anime) => ({
    id: anime.id,
    title: anime.title,
    episodes: anime.episodes.map((ep) => ({
      id: ep.id,
      title: ep.title,
      number: ep.number,
      size: ep.size,
      src: `/media/${encodeURIComponent(anime.id)}/${encodeURIComponent(ep.id)}`,
    })),
  }));
}

export function librarySummary(): { root: string; animes: number; episodes: number } {
  const animes = scanLibrary();
  return {
    root: mediaRoot(),
    animes: animes.length,
    episodes: animes.reduce((sum, a) => sum + a.episodes.length, 0),
  };
}
