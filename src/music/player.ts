import { Shoukaku, Track, Player } from "shoukaku";
import { TextChannel, VoiceBasedChannel } from "discord.js";
import { queues, GuildQueue, QueueItem, SpotifyMeta } from "./queue";
import { resolveSpotifyUrl } from "./spotify";
import { notifySpecialSong, notifyStop } from "../activity/server";
import { matchSpecialSong } from "../activity/specialSongs";
import { resolveStreamSources } from "../activity/youtube";

// ─────────────────────────────────────────────
// CONSTANTES
// ─────────────────────────────────────────────

const MAX_QUEUE_SIZE      = 500;
const AUTO_DISCONNECT_MS  = 3 * 60 * 1000; // 3 minutos sin actividad → desconectar

// ─────────────────────────────────────────────
// CACHÉ DE RESOLUCIONES
// Evita llamar a Lavalink dos veces por la misma query.
// Clave: query string → Track resuelto
// TTL: 30 minutos
// ─────────────────────────────────────────────

interface CacheEntry {
  track:     Track;
  expiresAt: number;
}

const resolveCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutos

function cacheGet(key: string): Track | null {
  const entry = resolveCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    resolveCache.delete(key);
    return null;
  }
  return entry.track;
}

function cacheSet(key: string, track: Track): void {
  resolveCache.set(key, { track, expiresAt: Date.now() + CACHE_TTL_MS });
}

// Limpia entradas expiradas cada 10 minutos para no acumular memoria
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of resolveCache) {
    if (now > entry.expiresAt) resolveCache.delete(key);
  }
}, 10 * 60 * 1000);

// ─────────────────────────────────────────────
// AUTO-DISCONNECT
// Timer por servidor — se activa cuando el canal de voz
// queda vacío o la cola se vacía. Se cancela si alguien
// vuelve o se añade música.
// ─────────────────────────────────────────────

const disconnectTimers = new Map<string, NodeJS.Timeout>();

async function safeSend(
  channel: TextChannel | null | undefined,
  content: string
): Promise<void> {
  if (!channel) return;
  try {
    await channel.send(content);
  } catch (err) {
    console.warn("[send] No se pudo enviar el mensaje:", err);
  }
}

function scheduleDisconnect(guildId: string, shoukaku: Shoukaku): void {
  cancelDisconnect(guildId); // cancela cualquier timer anterior

  const timer = setTimeout(async () => {
    disconnectTimers.delete(guildId);

    const queue = queues.get(guildId);

    // Si sigue reproduciendo activamente (no pausado), no desconectar.
    if (queue?.playing && !queue.paused) return;

    console.log(`[AutoDisconnect] Desconectando guild ${guildId} por inactividad`);
    if (queue) {
      await safeSend(queue.textChannel, "💤 Sin actividad — desconectando. ¡Hasta pronto!");
    }
    await cleanupGuild(guildId, shoukaku);
  }, AUTO_DISCONNECT_MS);

  disconnectTimers.set(guildId, timer);
}

function cancelDisconnect(guildId: string): void {
  const timer = disconnectTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    disconnectTimers.delete(guildId);
  }
}

/**
 * Llama a esto desde index.ts cuando detectes que el bot
 * quedó solo en el canal de voz (evento voiceStateUpdate).
 */
export function onVoiceChannelEmpty(
  guildId: string,
  shoukaku: Shoukaku
): void {
  const queue = queues.get(guildId);
  if (!queue) return;

  // Pausa la reproducción si estaba sonando
  if (queue.playing && !queue.paused) {
    queue.player.setPaused(true).catch(() => {});
    queue.pausedAt   = Date.now() - queue.startedAt;
    queue.paused     = true;
    queue.autoPaused = true;
  }

  scheduleDisconnect(guildId, shoukaku);
}

/**
 * Llama a esto cuando alguien vuelve al canal de voz.
 */
export function onVoiceChannelJoined(guildId: string): void {
  cancelDisconnect(guildId);

  const queue = queues.get(guildId);
  if (!queue || !queue.autoPaused) return;

  // Reanuda solo si la pausa la hizo el bot por quedarse solo.
  queue.player.setPaused(false).catch(() => {});
  queue.startedAt  = Date.now() - queue.pausedAt;
  queue.pausedAt   = 0;
  queue.paused     = false;
  queue.autoPaused = false;
}

// ─────────────────────────────────────────────
// PREFERENCIAS POR SERVIDOR
// ─────────────────────────────────────────────

const guildPrefs = new Map<string, { shuffle: boolean; loop: boolean; volume: number }>();

function getPrefs(guildId: string) {
  if (!guildPrefs.has(guildId)) {
    guildPrefs.set(guildId, { shuffle: false, loop: false, volume: 100 });
  }
  return guildPrefs.get(guildId)!;
}

// ─────────────────────────────────────────────
// METADATA HELPERS
// ─────────────────────────────────────────────

function buildSearchQuery(meta: SpotifyMeta): string {
  const combined = meta.artist ? `${meta.name} ${meta.artist}` : meta.name;
  return `ytsearch:${combined}`;
}

function buildSoundCloudQuery(meta: SpotifyMeta): string {
  const combined = meta.artist ? `${meta.name} ${meta.artist}` : meta.name;
  return `scsearch:${combined}`;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function buildProgressBar(current: number, total: number, size = 16): string {
  const pct    = Math.min(current / total, 1);
  const filled = Math.round(pct * size);
  const empty  = size - filled;
  return (
    "▬".repeat(Math.max(filled - 1, 0)) +
    (filled > 0 ? "●" : "") +
    "─".repeat(empty)
  );
}

function trimHistory(queue: GuildQueue): void {
  if (queue.history.length > MAX_QUEUE_SIZE) {
    queue.history.splice(0, queue.history.length - MAX_QUEUE_SIZE);
  }
}

// ─────────────────────────────────────────────
// LAVALINK RESOLUTION (con caché)
// ─────────────────────────────────────────────

function getNode(shoukaku: Shoukaku) {
  const node = shoukaku.nodes.get("main");
  if (!node) throw new Error("No hay nodo Lavalink disponible.");
  return node;
}

async function resolveQuery(
  shoukaku: Shoukaku,
  query: string,
  fallback?: string
): Promise<Track | null> {
  // Revisar caché primero
  const cached = cacheGet(query);
  if (cached) {
    console.log(`[Cache] Hit: ${query}`);
    return cached;
  }

  const node = getNode(shoukaku);

  const attempt = async (q: string): Promise<Track | null> => {
    try {
      const result = await node.rest.resolve(q);
      if (!result) return null;
      if (result.loadType === "empty" || result.loadType === "error") return null;
      if (result.loadType === "track")    return result.data as Track;
      if (result.loadType === "search")   return (result.data as Track[])[0] ?? null;
      if (result.loadType === "playlist") return (result.data as any).tracks?.[0] ?? null;
    } catch (err) {
      console.error(`[resolveQuery] Error con "${q}":`, err);
    }
    return null;
  };

  // Hasta 3 reintentos
  for (let i = 0; i < 3; i++) {
    const track = await attempt(query);
    if (track) {
      cacheSet(query, track); // guardar en caché
      return track;
    }
    if (i < 2) await new Promise((r) => setTimeout(r, 500));
  }

  // Fallback (por ejemplo SoundCloud cuando YouTube falla)
  if (fallback && fallback !== query) {
    const cachedFallback = cacheGet(fallback);
    if (cachedFallback) return cachedFallback;

    console.warn(`[resolveQuery] Fallback: ${fallback}`);
    for (let i = 0; i < 2; i++) {
      const track = await attempt(fallback);
      if (track) {
        cacheSet(fallback, track);
        return track;
      }
      if (i < 1) await new Promise((r) => setTimeout(r, 500));
    }
  }

  return null;
}

async function resolveItem(shoukaku: Shoukaku, item: QueueItem): Promise<Track | null> {
  if (item.track) return item.track;
  if (!item.pending) return null;
  return resolveQuery(
    shoukaku,
    buildSearchQuery(item.pending),
    buildSoundCloudQuery(item.pending)
  );
}

// ─────────────────────────────────────────────
// FALLBACK — SOUNDCLOUD
// Si una canción muere durante la reproducción,
// se buscan alternativas en SoundCloud.
// ─────────────────────────────────────────────

function cleanTitleForSearch(title: string): string {
  return title
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\((?:[^)]*)\)/g, " ")
    .replace(/\b(?:official\s+)?(?:music\s+)?video\b/gi, " ")
    .replace(/\blyric\s+video\b/gi, " ")
    .replace(/\baudio\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Marca tracks que ya vinieron de una fuente alternativa
// para no entrar en un bucle infinito de reintentos.
const fallbackTracks = new WeakSet<object>();
// Mismo criterio por id+fuente: Shoukaku puede entregar objetos Track
// nuevos para el mismo recurso al reportar fallos.
const fallbackKeys = new Set<string>();

function fallbackKey(t: Track): string {
  return `${t.info.sourceName ?? ""}|${t.info.identifier ?? ""}`;
}

function isFallbackTrack(t: Track | null | undefined): boolean {
  if (!t) return false;
  if (fallbackTracks.has(t)) return true;
  return t.info.identifier ? fallbackKeys.has(fallbackKey(t)) : false;
}

async function resolveAlternatives(
  shoukaku: Shoukaku,
  failed: Track,
  limit = 3
): Promise<Track[]> {
  const clean = cleanTitleForSearch(failed.info.title ?? "");
  if (!clean) return [];

  const node = getNode(shoukaku);
  const out: Track[] = [];

  const queries = [
    `scsearch:${clean}`,
    `scsearch:${clean} ${failed.info.author ?? ""}`.trim(),
  ];

  const seen = new Set<string>();

  for (const q of queries) {
    if (out.length >= limit) break;

    let results: Track[] = [];
    try {
      const res = await node.rest.resolve(q);
      if (res?.loadType === "search") results = (res.data as Track[]) ?? [];
    } catch (err) {
      console.warn(`[Alternativas] Error con "${q}":`, err);
    }

    for (const t of results) {
      if (out.length >= limit) break;
      if (!t?.encoded) continue;

      // Evitar duplicados y el mismo video que ya falló
      const key = `${t.info.identifier}|${t.info.length}`;
      if (seen.has(key)) continue;
      if (t.info.identifier && t.info.identifier === failed.info.identifier) continue;
      seen.add(key);

      fallbackTracks.add(t);
      if (t.info.identifier) fallbackKeys.add(fallbackKey(t));
      out.push(t);
    }
  }

  return out;
}

// ─────────────────────────────────────────────
// SHUFFLE UTILS
// ─────────────────────────────────────────────

function shuffleArray<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randomIndex(max: number): number {
  return Math.floor(Math.random() * max);
}

// ─────────────────────────────────────────────
// PLAYER CREATION
// ─────────────────────────────────────────────

async function getOrCreatePlayer(
  shoukaku: Shoukaku,
  guildId: string,
  voiceChannel: VoiceBasedChannel
): Promise<Player> {
  const stale = shoukaku.players.get(guildId);

  if (stale) {
    const hasConnection = shoukaku.connections.has(guildId);

    // Player y conexión sanos: reutilizar.
    if (queues.has(guildId) && hasConnection) return stale;

    console.log(`[Player] Limpiando player zombie de guild ${guildId}`);
    try { await shoukaku.leaveVoiceChannel(guildId); } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }

  return shoukaku.joinVoiceChannel({
    guildId,
    shardId: 0,
    channelId: voiceChannel.id,
    deaf: true,
  });
}

// ─────────────────────────────────────────────
// QUEUE INIT
// ─────────────────────────────────────────────

function initQueue(
  shoukaku: Shoukaku,
  guildId: string,
  player: Player,
  textChannel: TextChannel
): GuildQueue {
  const existing = queues.get(guildId);

  if (existing) {
    // Si el player se recreó (p. ej. se cerró la conexión de voz),
    // actualizamos la referencia y volvemos a enganchar los listeners.
    if (existing.player !== player) {
      existing.player = player;
      attachPlayerListeners(shoukaku, guildId, player);
    }
    existing.textChannel = textChannel;
    return existing;
  }

  const prefs = getPrefs(guildId);

  const queue: GuildQueue = {
    player,
    tracks:       [],
    history:      [],
    playing:      false,
    shuffle:      prefs.shuffle,
    loop:         prefs.loop,
    textChannel,
    currentTrack: null,
    startedAt:    0,
    pausedAt:     0,
    paused:       false,
    autoPaused:   false,
  };

  queues.set(guildId, queue);
  attachPlayerListeners(shoukaku, guildId, player);

  return queue;
}

// ─────────────────────────────────────────────
// ACTIVIDAD DE DISCORD (GIF de la ardilla)
// ─────────────────────────────────────────────
// Todo va envuelto en try/catch: un fallo del servidor de la Actividad
// nunca debe interrumpir la reproducción.

/**
 * Decide si el track recién empezado activa el GIF especial.
 * Se llama justo después de un playTrack exitoso.
 */
function updateActivityForTrack(guildId: string, track: Track): void {
  try {
    const match = matchSpecialSong(track.info);

    if (!match) {
      notifyStop(guildId);
      return;
    }

    // Si coincide por título pero el identifier aún no está fijado en la regla,
    // lo dejamos en el log para poder copiarlo a specialSongs.ts.
    const identifier = track.info.identifier?.trim() ?? "";
    if (match.matchedBy === "title" && !match.rule.identifiers.includes(identifier)) {
      console.log(
        "[Activity] Canción especial detectada por título (identifier sin fijar):",
        JSON.stringify({
          identifier,
          sourceName: track.info.sourceName,
          title: track.info.title,
          uri: track.info.uri,
        })
      );
    }

    notifySpecialSong(guildId, {
      gif: match.rule.gif,
      title: track.info.title,
    });
  } catch (err) {
    console.warn("[Activity] No se pudo actualizar el estado:", err);
  }
}

/**
 * Pide ocultar el GIF solo si no va a sonar otra canción.
 * Con loop activo y historial, playNext volverá a llenar la cola.
 */
function notifyStopIfIdle(guildId: string, queue?: GuildQueue | null): void {
  try {
    const q = queue ?? queues.get(guildId);
    if (q && q.loop && q.history.length > 0) return;
    if (q && q.tracks.length > 0) return;
    notifyStop(guildId);
  } catch (err) {
    console.warn("[Activity] No se pudo ocultar el GIF:", err);
  }
}

function attachPlayerListeners(
  shoukaku: Shoukaku,
  guildId: string,
  player: Player
): void {
  player.on("end", async (data) => {
    // loadFailed se maneja en `exception`; replaced/cleanup no deben avanzar.
    if (
      data.reason === "loadFailed" ||
      data.reason === "replaced" ||
      data.reason === "cleanup"
    ) {
      console.log(`[Player:${guildId}] end ignorado (${data.reason})`);
      return;
    }

    const q = queues.get(guildId);
    if (!q) return;

    q.playing      = false;
    q.currentTrack = null;
    q.paused       = false;
    q.autoPaused   = false;
    notifyStopIfIdle(guildId, q);
    cancelDisconnect(guildId);
    await playNext(shoukaku, guildId, q.textChannel);
  });

  player.on("exception", async (data) => {
    const q = queues.get(guildId);
    if (!q || !q.playing) return;

    const payload = data as any;
    const failed  = payload?.track as Track | undefined;
    const title   = failed?.info?.title ?? "desconocida";
    const detail  = payload?.exception?.message ?? payload?.exception?.cause ?? "sin detalle";
    console.warn(`[Player:${guildId}] Track no disponible: ${title} (${detail})`);

    q.playing      = false;
    q.currentTrack = null;
    q.paused       = false;
    q.autoPaused   = false;
    notifyStopIfIdle(guildId, q);

    // Si la canción no venía del fallback, buscar alternativas en SoundCloud.
    // Solo entra LA PRIMERA a la cola; el resto queda apartado en
    // `fallbackChain` y se prueba uno a uno si esa también falla
    // (sin ocupar la cola visible del usuario).
    if (failed && !isFallbackTrack(failed)) {
      const alts = await resolveAlternatives(shoukaku, failed);

      // La cola pudo borrarse mientras resolvíamos las alternativas.
      if (queues.get(guildId) !== q) return;

      if (alts.length > 0) {
        console.log(
          `[Player:${guildId}] ${alts.length} alternativa(s) para "${title}"`
        );
        for (const a of alts) {
          console.log(`   → ${a.info.title} (${a.info.sourceName})`);
        }
        q.fallbackChain = alts.slice(1);
        q.tracks.unshift({ track: alts[0] } as QueueItem);
        await safeSend(
          q.textChannel,
          `🔄 La canción falló — probando alternativa en SoundCloud…`
        );
      } else {
        q.fallbackChain = undefined;
        console.warn(`[Player:${guildId}] Sin alternativas: ${title}`);
      }
    } else if (failed && isFallbackTrack(failed)) {
      // La alternativa en curso también falló: probar la siguiente de
      // la cadena (nunca estuvo encolada; entra ahora, sola).
      const nextAlt = q.fallbackChain?.shift();
      if (nextAlt) {
        console.log(
          `[Player:${guildId}] Probando siguiente alternativa: ${nextAlt.info.title}`
        );
        q.tracks.unshift({ track: nextAlt } as QueueItem);
      } else {
        q.fallbackChain = undefined;
      }
    }

    await playNext(shoukaku, guildId, q.textChannel);
  });

  player.on("stuck", async () => {
    console.warn(`[Player:${guildId}] Track trabado, saltando…`);
    const q = queues.get(guildId);
    const current = q?.currentTrack;
    if (q && current && isFallbackTrack(current)) {
      // Si la trabada era una alternativa, la siguiente de la cadena
      // entra ahora (sola) en vez de perderse los reintentos restantes.
      const nextAlt = q.fallbackChain?.shift();
      if (nextAlt) {
        console.log(
          `[Player:${guildId}] Probando siguiente alternativa: ${nextAlt.info.title}`
        );
        q.tracks.unshift({ track: nextAlt } as QueueItem);
      }
    } else if (q && current) {
      // Canción original trabada: igual que en `exception`, probar
      // la primera alternativa de SoundCloud (resto en cadena apartada).
      const alts = await resolveAlternatives(shoukaku, current);
      if (queues.get(guildId) === q && alts.length > 0) {
        console.log(
          `[Player:${guildId}] ${alts.length} alternativa(s) para "${current.info.title}"`
        );
        q.fallbackChain = alts.slice(1);
        q.tracks.unshift({ track: alts[0] } as QueueItem);
        await safeSend(
          q.textChannel,
          `🔄 La canción se trabó — probando alternativa en SoundCloud…`
        );
      }
    }
    notifyStopIfIdle(guildId);
    try { await player.stopTrack(); } catch {}
  });

  player.on("closed", (data) => {
    console.warn(`[Player:${guildId}] Conexión de voz cerrada`, data);
    const q = queues.get(guildId);
    notifyStop(guildId);
    if (!q) return;
    q.playing      = false;
    q.currentTrack = null;
    q.paused       = false;
    q.autoPaused   = false;
  });
}

// ─────────────────────────────────────────────
// CLEANUP
// ─────────────────────────────────────────────

async function cleanupGuild(
  guildId: string,
  shoukaku?: Shoukaku
): Promise<void> {
  cancelDisconnect(guildId);
  notifyStop(guildId);

  const queue = queues.get(guildId);
  queues.delete(guildId);

  if (queue) {
    queue.playing      = false;
    queue.tracks       = [];
    queue.history      = [];
    queue.currentTrack = null;
    queue.paused       = false;
    queue.autoPaused   = false;
  }

  if (shoukaku) {
    try { await shoukaku.leaveVoiceChannel(guildId); } catch {}
  } else if (queue) {
    try { await queue.player.destroy(); } catch {}
  }
}

// ─────────────────────────────────────────────
// PLAY SONG — ENTRY POINT
// Devuelve el mensaje que se mostrará como respuesta al comando.
// ─────────────────────────────────────────────

export async function playSong(
  shoukaku: Shoukaku,
  guildId: string,
  voiceChannel: VoiceBasedChannel,
  textChannel: TextChannel,
  query: string
): Promise<string> {
  try {
    cancelDisconnect(guildId); // alguien usó /play → cancelar timer de inactividad

    // No mover al bot de canal si ya está reproduciendo en otro.
    const existingConnection = shoukaku.connections.get(guildId);
    if (existingConnection?.channelId && existingConnection.channelId !== voiceChannel.id) {
      return `❌ Ya estoy reproduciendo en <#${existingConnection.channelId}>. Únete a ese canal o usa \`/stop\`.`;
    }

    const player = await getOrCreatePlayer(shoukaku, guildId, voiceChannel);
    const queue  = initQueue(shoukaku, guildId, player, textChannel);
    queue.textChannel = textChannel;

    // ─── SPOTIFY ────────────────────────────────────────────────────────
    if (query.includes("spotify.com")) {
      await safeSend(textChannel, "🎧 Conectando con Spotify...");

      let info: Awaited<ReturnType<typeof resolveSpotifyUrl>>;
      try {
        info = await resolveSpotifyUrl(query);
      } catch (err) {
        console.error("[Spotify] Error:", err);
        return "❌ No se pudo leer el enlace de Spotify.";
      }

      const { name: resourceName, total, tracks: allMetas } = info;

      if (allMetas.length === 0) {
        return "❌ No se encontraron canciones.";
      }

      const limited    = allMetas.slice(0, MAX_QUEUE_SIZE);
      const isPlaylist = limited.length > 1;
      const wasLimited = allMetas.length > MAX_QUEUE_SIZE;
      const limitNote  = wasLimited ? ` (máx. ${MAX_QUEUE_SIZE} de ${total})` : "";

      if (queue.shuffle && isPlaylist) {
        const idx        = randomIndex(limited.length);
        const chosenMeta = limited[idx];

        const firstTrack = await resolveQuery(
          shoukaku,
          buildSearchQuery(chosenMeta),
          buildSoundCloudQuery(chosenMeta)
        );

        if (!firstTrack) {
          return "❌ No se encontró la primera canción.";
        }

        const restItems: QueueItem[] = shuffleArray(
          limited.filter((_, i) => i !== idx)
        ).map((m) => ({ pending: m } as QueueItem));

        const firstItem: QueueItem = { track: firstTrack };
        queue.tracks.push(firstItem, ...restItems);
        queue.history.push(firstItem, ...restItems);
        trimHistory(queue);

        if (queue.playing) preloadNext(shoukaku, queue);
        if (!queue.playing) await playNext(shoukaku, guildId, queue.textChannel);

        return (
          `🔀 Shuffle ON — **${resourceName}**\n` +
          `📋 ${limited.length} canciones${limitNote}\n` +
          `✅ **${chosenMeta.name}** + ${restItems.length} más en cola.`
        );
      }

      const firstMeta = limited[0];

      const firstTrack = await resolveQuery(
        shoukaku,
        buildSearchQuery(firstMeta),
        buildSoundCloudQuery(firstMeta)
      );

      if (!firstTrack) {
        return "❌ No se encontró la primera canción.";
      }

      const firstItem: QueueItem = { track: firstTrack };
      queue.tracks.push(firstItem);
      queue.history.push(firstItem);

      if (isPlaylist) {
        const restItems: QueueItem[] = limited
          .slice(1)
          .map((m) => ({ pending: m } as QueueItem));
        queue.tracks.push(...restItems);
        queue.history.push(...restItems);
      }

      trimHistory(queue);
      if (queue.playing) preloadNext(shoukaku, queue);
      if (!queue.playing) await playNext(shoukaku, guildId, queue.textChannel);

      return isPlaylist
        ? `📋 **${resourceName}** — ${limited.length} canciones${limitNote}\n▶️ Arrancando: **${firstMeta.name}**...`
        : `🎵 **${firstMeta.name}** — añadido a la cola.`;
    }

    // ─── YOUTUBE / BÚSQUEDA NORMAL ──────────────────────────────────────
    const isUrl      = /^https?:\/\//.test(query);
    const identifier = isUrl ? query : `ytsearch:${query}`;
    const fallback   = isUrl ? undefined : `scsearch:${query}`;

    const resolved = await resolveQuery(shoukaku, identifier, fallback);

    if (!resolved) {
      return "❌ No se encontró ningún resultado.";
    }

    const item: QueueItem = { track: resolved };
    queue.tracks.push(item);
    queue.history.push(item);
    trimHistory(queue);

    if (queue.playing) preloadNext(shoukaku, queue);
    if (!queue.playing) await playNext(shoukaku, guildId, queue.textChannel);

    return queue.currentTrack === resolved
      ? `▶️ Reproduciendo: **${resolved.info.title}**`
      : `➕ Añadido: **${resolved.info.title}**`;

  } catch (err) {
    console.error("[playSong] Error inesperado:", err);
    return "❌ Error inesperado reproduciendo música.";
  }
}

// ─────────────────────────────────────────────
// PLAY NEXT
// ─────────────────────────────────────────────

// Evita que `end` y `exception` disparen dos reproducciones a la vez.
const advancing      = new Set<string>();
const advancePending = new Set<string>();

/**
 * Precarga en segundo plano la siguiente pista mientras suena la
 * actual, en dos capas:
 *  1. Si está pendiente (p. ej. de una playlist de Spotify), resolver
 *     sus metadatos (`loadtracks`, ~4s en la Pi se solapan).
 *  2. Si ya está resuelta y es de YouTube, pre-extraer su URL directa
 *     de audio (el trabajo pesado, ~11s) para reproducirla al instante
 *     al llegar el cambio (ver `prepareNextAudio`).
 */
function preloadNext(shoukaku: Shoukaku, queue: GuildQueue): void {
  const next = queue.tracks[0];
  if (!next) return;

  if (next.pending && !next.track) {
    void resolveItem(shoukaku, next)
      .then((track) => {
        if (track) {
          next.track = track;
          prepareNextAudio(shoukaku, next);
        }
      })
      .catch(() => {});
    return;
  }

  if (next.track) prepareNextAudio(shoukaku, next);
}

function youtubeIdFromTrack(track: Track): string | null {
  const id = track.info.identifier ?? "";
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
  const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(track.info.uri ?? "");
  return m?.[1] ?? null;
}

/**
 * Pre-extrae la URL directa de audio de la siguiente pista de YouTube
 * (mismo resolver que usa la Activity) y la deja lista como pista de
 * fuente http: al llegar el cambio, Lavalink solo conecta al CDN.
 * Si algo falla, la pista se reproduce por el camino normal.
 */
function prepareNextAudio(shoukaku: Shoukaku, item: QueueItem): void {
  const orig = item.track;
  if (!orig || item.prepared || item.preparingAudio) return;

  const source = orig.info.sourceName ?? "";
  if (source !== "youtube" && source !== "yt-dlp") return;

  const videoId = youtubeIdFromTrack(orig);
  if (!videoId) return;

  item.preparingAudio = true;
  const startedAt = Date.now();
  void (async () => {
    try {
      const sources = await resolveStreamSources(videoId);
      // Par vídeo+audio: usar solo el audio. Formato único: es
      // progresivo (trae el audio), también sirve para música.
      const audioUrl = sources.audioUrl ?? sources.videoUrl;
      if (!audioUrl) return;

      const res = await getNode(shoukaku).rest.resolve(audioUrl);
      if (!res || res.loadType !== "track") return;

      const prepared = res.data as Track;
      // Conserva los metadatos visibles de la pista original; solo
      // cambia el stream (encoded) al de la URL directa.
      prepared.info = {
        ...prepared.info,
        title: orig.info.title,
        author: orig.info.author,
        length: orig.info.length,
        uri: orig.info.uri,
        identifier: orig.info.identifier,
      };
      item.prepared = { track: prepared, expiresAt: sources.expiresAt };
      console.log(
        `[Preload] Audio directo listo en ${Date.now() - startedAt}ms: ${orig.info.title}`
      );
    } catch (err) {
      console.warn(
        `[Preload] Sin pre-extraer "${orig.info.title}":`,
        err instanceof Error ? err.message : err
      );
    } finally {
      item.preparingAudio = false;
    }
  })();
}

async function playNextInternal(
  shoukaku: Shoukaku,
  guildId: string,
  textChannel: TextChannel
): Promise<void> {
  const queue = queues.get(guildId);
  if (!queue) return;

  while (true) {
    if (queue.tracks.length === 0 && queue.loop && queue.history.length > 0) {
      queue.tracks = queue.shuffle
        ? shuffleArray([...queue.history])
        : [...queue.history];
    }

    if (queue.shuffle && queue.tracks.length > 1) {
      const idx = randomIndex(queue.tracks.length);
      const [chosen] = queue.tracks.splice(idx, 1);
      queue.tracks.unshift(chosen);
    }

    const next = queue.tracks.shift();

    if (!next) {
      advancePending.delete(guildId);
      queue.fallbackChain = undefined;
      notifyStop(guildId);
      await safeSend(queue.textChannel ?? textChannel, "📭 Cola vacía. ¡Hasta la próxima!");
      // Programa desconexión en vez de desconectar inmediatamente
      // por si el usuario quiere añadir más canciones rápidamente
      scheduleDisconnect(guildId, shoukaku);
      return;
    }

    let track: Track | null = null;

    if (next.track) {
      // Versión pre-extraída (URL directa): cambio casi instantáneo.
      // Si caducó, se descarta y se reproduce la pista normal.
      track =
        next.prepared && Date.now() < next.prepared.expiresAt
          ? next.prepared.track
          : next.track;
    } else if (next.pending) {
      const label = next.pending.artist
        ? `${next.pending.name} - ${next.pending.artist}`
        : next.pending.name;
      console.log(`[Lazy] Resolviendo: ${label}`);
      track = await resolveItem(shoukaku, next);

      if (!track) {
        console.warn(`[Lazy] No encontrado, saltando: ${label}`);
        queue.playing = false;
        continue;
      }
    }

    if (!track) {
      queue.playing = false;
      continue;
    }

    queue.playing      = true;
    queue.currentTrack = track;
    // Una pista normal nueva cierra cualquier cadena de alternativas
    // pendiente; una alternativa en curso la conserva por si falla.
    if (!isFallbackTrack(track)) queue.fallbackChain = undefined;
    queue.startedAt    = Date.now();
    queue.pausedAt     = 0;
    queue.paused       = false;
    queue.autoPaused   = false;

    try {
      await queue.player.playTrack({ track: { encoded: track.encoded } });

      // Actividad: mostrar el GIF si es la canción especial (o volver a espera).
      updateActivityForTrack(guildId, track);

      const dur       = track.info.length ? formatDuration(track.info.length) : "?";
      const remaining = queue.tracks.length;

      await safeSend(
        queue.textChannel ?? textChannel,
        `🎵 **${track.info.title}** \`[${dur}]\`` +
        (remaining > 0 ? ` — 📋 ${remaining} en cola` : "")
      );
      preloadNext(shoukaku, queue);
      return;
    } catch (err) {
      console.error("[playNext] Error:", err);
      queue.playing      = false;
      queue.currentTrack = null;
      continue;
    }
  }
}

export async function playNext(
  shoukaku: Shoukaku,
  guildId: string,
  textChannel: TextChannel
): Promise<void> {
  if (advancing.has(guildId)) {
    advancePending.add(guildId);
    return;
  }

  advancing.add(guildId);
  try {
    do {
      advancePending.delete(guildId);
      await playNextInternal(shoukaku, guildId, textChannel);
    } while (advancePending.has(guildId));
  } catch (err) {
    console.error(`[playNext:${guildId}] Error no controlado:`, err);
  } finally {
    advancing.delete(guildId);
  }
}

// ─────────────────────────────────────────────
// SKIP / STOP / PAUSE / RESUME / SEEK
// ─────────────────────────────────────────────

export async function skipSong(guildId: string): Promise<"skipped" | "not_playing"> {
  const queue = queues.get(guildId);
  if (!queue || !queue.playing) return "not_playing";
  await queue.player.stopTrack();
  return "skipped";
}

export async function stopSong(
  guildId: string,
  shoukaku?: Shoukaku
): Promise<void> {
  await cleanupGuild(guildId, shoukaku);
}

export async function pauseSong(guildId: string): Promise<"paused" | "not_playing"> {
  const queue = queues.get(guildId);
  if (!queue || !queue.playing || queue.paused) return "not_playing";
  await queue.player.setPaused(true);
  queue.pausedAt   = Date.now() - queue.startedAt;
  queue.paused     = true;
  queue.autoPaused = false;
  return "paused";
}

export async function resumeSong(guildId: string): Promise<"resumed" | "not_paused"> {
  const queue = queues.get(guildId);
  if (!queue || !queue.paused) return "not_paused";
  await queue.player.setPaused(false);
  queue.startedAt  = Date.now() - queue.pausedAt;
  queue.pausedAt   = 0;
  queue.paused     = false;
  queue.autoPaused = false;
  return "resumed";
}

export type SeekResult = "ok" | "not_playing" | "out_of_range" | "not_seekable";

export async function seekSong(
  guildId: string,
  positionMs: number
): Promise<SeekResult> {
  const queue = queues.get(guildId);
  if (!queue || !queue.playing || !queue.currentTrack) return "not_playing";
  const track = queue.currentTrack;
  if (track.info.isStream) return "not_seekable";
  const duration = track.info.length ?? 0;
  if (positionMs < 0 || positionMs > duration) return "out_of_range";
  await queue.player.seekTo(positionMs);
  queue.startedAt = Date.now() - positionMs;
  queue.pausedAt  = 0;
  return "ok";
}

// ─────────────────────────────────────────────
// NOW PLAYING
// ─────────────────────────────────────────────

export interface NowPlayingInfo {
  title:     string;
  author:    string;
  uri:       string | null;
  duration:  number;
  position:  number;
  paused:    boolean;
  shuffle:   boolean;
  loop:      boolean;
  remaining: number;
}

export function getNowPlaying(guildId: string): NowPlayingInfo | null {
  const queue = queues.get(guildId);
  if (!queue || !queue.currentTrack) return null;
  const track   = queue.currentTrack;
  const elapsed = queue.paused
    ? queue.pausedAt
    : Date.now() - queue.startedAt;
  return {
    title:     track.info.title,
    author:    track.info.author,
    uri:       track.info.uri ?? null,
    duration:  track.info.length ?? 0,
    position:  Math.min(elapsed, track.info.length ?? elapsed),
    paused:    queue.paused,
    shuffle:   queue.shuffle,
    loop:      queue.loop,
    remaining: queue.tracks.length,
  };
}

// ─────────────────────────────────────────────
// TOGGLES
// ─────────────────────────────────────────────

export function toggleShuffle(guildId: string): boolean {
  const prefs = getPrefs(guildId);
  prefs.shuffle = !prefs.shuffle;
  const queue = queues.get(guildId);
  if (queue) queue.shuffle = prefs.shuffle;
  return prefs.shuffle;
}

export function toggleLoop(guildId: string): boolean {
  const prefs = getPrefs(guildId);
  prefs.loop = !prefs.loop;
  const queue = queues.get(guildId);
  if (queue) queue.loop = prefs.loop;
  return prefs.loop;
}

export function getShuffleState(guildId: string): boolean {
  return queues.get(guildId)?.shuffle ?? getPrefs(guildId).shuffle;
}

// ─────────────────────────────────────────────
// QUEUE VIEW
// ─────────────────────────────────────────────

export function getQueue(guildId: string): string {
  const queue = queues.get(guildId);
  if (!queue || queue.tracks.length === 0) return "📭 La cola está vacía.";

  const lines = queue.tracks.slice(0, 20).map((item, i) => {
    if (item.track) {
      const dur = item.track.info.length ? formatDuration(item.track.info.length) : "?";
      return `\`${i + 1}.\` **${item.track.info.title}** \`[${dur}]\``;
    }
    if (item.pending) {
      const label = item.pending.artist
        ? `${item.pending.name} — ${item.pending.artist}`
        : item.pending.name;
      return `\`${i + 1}.\` ⏳ ${label}`;
    }
    return `\`${i + 1}.\` *(desconocido)*`;
  });

  const extra = queue.tracks.length > 20
    ? `\n_...y ${queue.tracks.length - 20} más._`
    : "";

  return `🎶 **Cola (${queue.tracks.length} canciones):**\n${lines.join("\n")}${extra}`;
}
