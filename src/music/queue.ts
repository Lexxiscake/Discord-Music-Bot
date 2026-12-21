import { Player, Track } from "shoukaku";
import { TextChannel } from "discord.js";

export interface SpotifyMeta {
  name: string;
  artist: string;
}

export interface QueueItem {
  track?: Track;
  pending?: SpotifyMeta;
}

export interface GuildQueue {
  player: Player;
  tracks: QueueItem[];
  history: QueueItem[];
  playing: boolean;
  shuffle: boolean;
  loop: boolean;

  /** Canal de texto donde se invocó /play por última vez. */
  textChannel: TextChannel;

  // ── Estado de la canción actual ──────────────
  /** Track que está sonando ahora mismo */
  currentTrack: Track | null;
  /** Timestamp (Date.now()) en que arrancó la canción actual */
  startedAt: number;
  /** Milisegundos acumulados antes de la pausa actual */
  pausedAt: number;
  /** true si el player está pausado */
  paused: boolean;
  /** true si la pausa la hizo el bot al quedarse solo el canal */
  autoPaused: boolean;
  /**
   * Alternativas de SoundCloud pendientes de probar para la canción
   * actual (en orden). NO forman parte de `tracks`: se consumen de una
   * en una solo si la alternativa en curso también falla.
   */
  fallbackChain?: Track[];
}

export const queues = new Map<string, GuildQueue>();
