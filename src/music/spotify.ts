import { SpotifyMeta } from "./queue";

const nodeFetch = require("node-fetch");

// ─────────────────────────────────────────────
// CONFIGURACIÓN / TOKENS
// ─────────────────────────────────────────────

const SPOTIFY_CLIENT_ID     = process.env.SPOTIFY_CLIENT_ID?.trim();
const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET?.trim();
const SPOTIFY_REFRESH_TOKEN = process.env.SPOTIFY_REFRESH_TOKEN?.trim();

const HAS_CREDENTIALS = Boolean(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET);
const HAS_USER_AUTH   = Boolean(HAS_CREDENTIALS && SPOTIFY_REFRESH_TOKEN);

let accessToken   = "";
let tokenExpiresAt = 0;

interface SpotifyApiError extends Error {
  statusCode?: number;
  body?: any;
}

function makeApiError(statusCode: number, body: any): SpotifyApiError {
  const err = new Error(
    body?.error?.message || body?.error_description || `Spotify API ${statusCode}`
  ) as SpotifyApiError;
  err.statusCode = statusCode;
  err.body = body;
  return err;
}

async function ensureToken(): Promise<string> {
  if (!HAS_CREDENTIALS) {
    throw new Error("SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET no configurados");
  }

  if (accessToken && Date.now() < tokenExpiresAt - 30_000) {
    return accessToken;
  }

  const params = new URLSearchParams();

  if (HAS_USER_AUTH) {
    params.set("grant_type", "refresh_token");
    params.set("refresh_token", SPOTIFY_REFRESH_TOKEN!);
  } else {
    params.set("grant_type", "client_credentials");
  }

  const basic = Buffer.from(
    `${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`
  ).toString("base64");

  const res = await nodeFetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });

  const data: any = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw makeApiError(res.status, data);
  }

  accessToken    = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in ?? 3600) * 1000;

  if (data.refresh_token && data.refresh_token !== SPOTIFY_REFRESH_TOKEN) {
    console.warn(
      "[Spotify] Spotify emitió un refresh_token nuevo. " +
      "Actualiza SPOTIFY_REFRESH_TOKEN en .env con:\n" + data.refresh_token
    );
  }

  console.log(
    `[Spotify] Token ${HAS_USER_AUTH ? "de usuario" : "de cliente"} renovado ` +
    `(${data.expires_in ?? 3600}s)`
  );

  return accessToken;
}

async function spotifyGet(path: string): Promise<any> {
  const token = await ensureToken();

  const res = await nodeFetch(`https://api.spotify.com/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const data: any = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw makeApiError(res.status, data);
  }

  return data;
}

// ─────────────────────────────────────────────
// FALLBACK — spotify-url-info (scraping)
// ─────────────────────────────────────────────

const { getData: scrapGetData, getTracks: scrapGetTracks } =
  require("spotify-url-info")(nodeFetch);

// ─────────────────────────────────────────────
// VALIDACIÓN DE ARTISTAS
// ─────────────────────────────────────────────

const ARTIST_BLACKLIST = [
  "playlist", "spotify", "album", "single", "ep",
  "compilation", "various artists", "varios artistas",
];
const LOOKS_LIKE_USERNAME = /^[A-Z][a-z]+[A-Z][a-z]+\d*$|^\w{3,}\d{3,}$/;

function isValidArtist(value: unknown): value is string {
  if (!value || typeof value !== "string") return false;
  const s = value.trim();
  if (s.length < 2) return false;
  if (ARTIST_BLACKLIST.some((b) => s.toLowerCase().includes(b))) return false;
  if (LOOKS_LIKE_USERNAME.test(s)) return false;
  return true;
}

function extractArtistFromObjects(artists: Array<{ name: string }>): string {
  return artists
    .map((a) => a.name)
    .filter(isValidArtist)
    .slice(0, 2)
    .join(" ");
}

// ─────────────────────────────────────────────
// RESULTADO PÚBLICO
// ─────────────────────────────────────────────

export interface SpotifyResult {
  name: string;
  total: number;
  tracks: SpotifyMeta[];
}

// ─────────────────────────────────────────────
// EXTRAE ID Y TIPO DE URL
// ─────────────────────────────────────────────

function parseUrl(url: string): { type: "track" | "playlist" | "album"; id: string } | null {
  // Soporta URLs con y sin prefijo de idioma:
  //   open.spotify.com/track/ID
  //   open.spotify.com/intl-es/track/ID
  //   spotify:track:ID
  // También limpia el query string (?si=xxx) antes de parsear
  const clean = url.split("?")[0];
  const match = clean.match(
    /(?:open\.spotify\.com\/(?:intl-[a-z]+\/)?)?(track|playlist|album)[/:]([A-Za-z0-9]+)/
  );
  if (!match) return null;
  return { type: match[1] as "track" | "playlist" | "album", id: match[2] };
}

// ─────────────────────────────────────────────
// WEB API — TRACK
// ─────────────────────────────────────────────

async function apiGetTrack(id: string): Promise<SpotifyResult> {
  const track = await spotifyGet(`/tracks/${id}`);
  const name  = track.name?.trim();
  if (!name) throw new Error("Track sin nombre");

  const artist = extractArtistFromObjects(track.artists ?? []);
  return { name, total: 1, tracks: [{ name, artist }] };
}

// ─────────────────────────────────────────────
// WEB API — PLAYLIST
// Endpoint nuevo: /playlists/{id}/items
// Solo devuelve items de playlists propias o colaborativas.
// ─────────────────────────────────────────────

function extractMetasFromItems(items: any[]): SpotifyMeta[] {
  const metas: SpotifyMeta[] = [];

  for (const entry of items) {
    // Formato nuevo: entry.item | formato antiguo: entry.track
    const t = entry?.item ?? entry?.track;
    if (!t || t.type !== "track" || !t.name?.trim()) continue;

    metas.push({
      name:   t.name.trim(),
      artist: extractArtistFromObjects(t.artists ?? []),
    });
  }

  return metas;
}

async function apiGetPlaylist(id: string): Promise<SpotifyResult> {
  const playlist = await spotifyGet(`/playlists/${id}`);
  const name     = playlist.name?.trim() || "Playlist";

  // Formato nuevo: items.total | formato antiguo: tracks.total
  let total = playlist.items?.total ?? playlist.tracks?.total ?? 0;

  const metas: SpotifyMeta[] = [];
  const limit = 50; // máximo permitido por el endpoint /items
  let offset  = 0;

  while (true) {
    const page = await spotifyGet(
      `/playlists/${id}/items?limit=${limit}&offset=${offset}`
    );

    const items = Array.isArray(page.items) ? page.items : [];
    metas.push(...extractMetasFromItems(items));

    total   = page.total ?? total;
    offset += items.length;

    console.log(`[Spotify API] Playlist ${id}: ${metas.length}/${total}`);

    if (items.length === 0 || offset >= total) break;
  }

  return { name, total, tracks: metas };
}

// ─────────────────────────────────────────────
// WEB API — ALBUM
// Los álbumes siguen siendo catálogo público.
// ─────────────────────────────────────────────

async function apiGetAlbum(id: string): Promise<SpotifyResult> {
  const album       = await spotifyGet(`/albums/${id}`);
  const albumArtist = extractArtistFromObjects(album.artists ?? []);
  const total       = album.tracks?.total ?? album.total_tracks ?? 0;
  const metas: SpotifyMeta[] = [];

  const limit = 50;
  let offset  = 0;

  while (offset < total) {
    const page = await spotifyGet(
      `/albums/${id}/tracks?limit=${limit}&offset=${offset}`
    );

    const items = Array.isArray(page.items) ? page.items : [];

    for (const t of items) {
      if (!t?.name?.trim()) continue;
      metas.push({
        name:   t.name.trim(),
        artist: extractArtistFromObjects(t.artists ?? []) || albumArtist,
      });
    }

    offset += items.length;
    console.log(`[Spotify API] Album ${id}: ${metas.length}/${total}`);

    if (items.length === 0) break;
  }

  return { name: album.name ?? "Album", total, tracks: metas };
}

// ─────────────────────────────────────────────
// FALLBACK — scraping
// ─────────────────────────────────────────────

async function scrapingFallback(url: string): Promise<SpotifyResult> {
  console.warn("[Spotify] Resolviendo vía scraping (sin Web API o sin permisos)");

  const [rawTracks, meta] = await Promise.all([
    scrapGetTracks(url),
    scrapGetData(url).catch(() => ({})),
  ]);

  const tracks = Array.isArray(rawTracks) ? rawTracks : [];
  const metas: SpotifyMeta[] = [];

  for (const t of tracks) {
    const name = (t?.name ?? t?.title ?? "").trim();
    if (!name) continue;

    let artist = "";
    if (Array.isArray(t?.artists)) {
      artist = t.artists
        .map((a: any) => (typeof a === "string" ? a : a?.name))
        .filter(isValidArtist)
        .slice(0, 2)
        .join(" ");
    } else if (isValidArtist(t?.artist)) {
      artist = t.artist.trim();
    } else if (isValidArtist(t?.subtitle)) {
      artist = t.subtitle.trim();
    }

    metas.push({ name, artist });
  }

  if (metas.length >= 100) {
    console.warn(
      "[Spotify] El scraping devolvió 100 pistas (límite). " +
      "Para playlists mayores, autoriza tu cuenta con `npm run spotify-auth` " +
      "y usa una playlist propia o colaborativa."
    );
  }

  return {
    name:   meta?.name ?? meta?.title ?? "Spotify",
    total:  meta?.tracks?.total ?? metas.length,
    tracks: metas,
  };
}

// ─────────────────────────────────────────────
// ENTRY POINT PÚBLICO
// ─────────────────────────────────────────────

/**
 * Resuelve cualquier URL de Spotify.
 *
 * Estrategia:
 * 1. Sin credenciales → scraping.
 * 2. Con credenciales → Web API oficial.
 *    - Track/album: catálogo público (funciona con client credentials).
 *    - Playlist: requiere OAuth de usuario y que la playlist sea propia
 *      o colaborativa (política de Spotify desde febrero 2026).
 * 3. Si la API responde 401/403/404 → scraping (máximo 100 pistas).
 */
export async function resolveSpotifyUrl(url: string): Promise<SpotifyResult> {
  const parsed = parseUrl(url);
  if (!parsed) throw new Error(`URL de Spotify no reconocida: ${url}`);

  if (!HAS_CREDENTIALS) {
    return scrapingFallback(url);
  }

  try {
    switch (parsed.type) {
      case "track":    return await apiGetTrack(parsed.id);
      case "playlist": return await apiGetPlaylist(parsed.id);
      case "album":    return await apiGetAlbum(parsed.id);
    }
  } catch (err: any) {
    const status = err?.statusCode ?? err?.body?.error?.status;

    if (status === 401 || status === 403 || status === 404) {
      console.warn(
        `[Spotify] API ${status} para ${parsed.type}. ` +
        "Spotify solo permite leer items de playlists propias/colaborativas " +
        "con OAuth de usuario. Usando scraping (máx. 100 pistas)."
      );
      return scrapingFallback(url);
    }

    throw err;
  }
}
