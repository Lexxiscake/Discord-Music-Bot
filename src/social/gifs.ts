const nodeFetch = require("node-fetch");

const REQUEST_TIMEOUT_MS = 3500;
const RECENT_LIMIT = 8;

interface GifSource {
  name: string;
  build: (reaction: string) => string;
  parse: (data: any) => string | null;
  supports: Set<string>;
}

/**
 * Cada fuente devuelve GIFs de anime para una reacción concreta.
 * Se combinan varias para tener variedad y para que, si una cae,
 * la interacción siga mostrando imagen.
 */
const SOURCES: GifSource[] = [
  {
    name: "otakugifs",
    build: (reaction) =>
      `https://api.otakugifs.xyz/gif?reaction=${encodeURIComponent(reaction)}`,
    parse: (data) => (data && typeof data.url === "string" ? data.url : null),
    supports: new Set([
      "hug",
      "pat",
      "cuddle",
      "kiss",
      "slap",
      "punch",
      "poke",
      "tickle",
      "wave",
      "dance",
      "cry",
      "laugh",
      "blush",
      "smile",
      "wink",
      "bite",
      "handhold",
      "happy",
      "pout",
      "shy",
      "smug",
      "sleep",
    ]),
  },
  {
    name: "purrbot",
    build: (reaction) =>
      `https://api.purrbot.site/v2/img/sfw/${encodeURIComponent(reaction)}/gif`,
    parse: (data) => (data && typeof data.link === "string" ? data.link : null),
    supports: new Set([
      "hug",
      "pat",
      "cuddle",
      "kiss",
      "slap",
      "poke",
      "tickle",
      "dance",
      "cry",
      "blush",
      "smile",
      "bite",
      "pout",
      "feed",
    ]),
  },
  {
    name: "nekos.life",
    build: (reaction) =>
      `https://nekos.life/api/v2/img/${encodeURIComponent(reaction)}`,
    parse: (data) => (data && typeof data.url === "string" ? data.url : null),
    supports: new Set(["hug", "pat", "cuddle", "kiss", "slap", "tickle", "smug", "feed"]),
  },
];

/** Última URL válida por reacción, usada solo como respaldo. */
const lastUrls = new Map<string, string>();
/** URLs recientes por reacción para evitar repetir el mismo GIF seguido. */
const recentUrls = new Map<string, string[]>();

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function fetchFrom(source: GifSource, reaction: string): Promise<string | null> {
  try {
    const res = await nodeFetch(source.build(reaction), {
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        "User-Agent": "AikoBot/1.0 (Discord bot; social interactions)",
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      console.warn(`[Social] ${source.name} (${reaction}) respondió ${res.status}`);
      return null;
    }

    const data = await res.json();
    const url = source.parse(data);
    return typeof url === "string" && url.startsWith("http") ? url : null;
  } catch (err: any) {
    console.warn(
      `[Social] ${source.name} no respondió para ${reaction}:`,
      err?.message ?? err
    );
    return null;
  }
}

/**
 * Devuelve un GIF de anime relacionado con la reacción.
 * Intenta varias fuentes en orden aleatorio y evita repetir
 * las últimas imágenes de esa misma interacción.
 */
export async function getReactionGif(reaction: string): Promise<string | null> {
  const candidates = shuffle(SOURCES.filter((source) => source.supports.has(reaction)));
  if (candidates.length === 0) return lastUrls.get(reaction) ?? null;

  const recent = recentUrls.get(reaction) ?? [];

  for (const source of candidates) {
    // Si la API devuelve justo el GIF que acabamos de mostrar, reintenta
    // una vez con la misma fuente antes de pasar a la siguiente.
    for (let attempt = 0; attempt < 2; attempt++) {
      const url = await fetchFrom(source, reaction);
      if (!url) break;
      if (recent.includes(url)) continue;

      recentUrls.set(reaction, [...recent.slice(-(RECENT_LIMIT - 1)), url]);
      lastUrls.set(reaction, url);
      return url;
    }
  }

  // Todas fallaron o repetían: al menos mantén la última que funcionó.
  return lastUrls.get(reaction) ?? null;
}
