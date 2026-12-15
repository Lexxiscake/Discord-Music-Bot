import fs from "fs";
import path from "path";

export interface InteractionStats {
  given: Record<string, number>;
  received: Record<string, number>;
}

export interface InteractionCounts {
  /** Veces que se ha usado esta interacción en todo el servidor. */
  total: number;
  /** Veces que estas dos personas han usado esta interacción (en ambos sentidos). */
  pair: number;
  /** Veces que el autor ha dado esta interacción. */
  given: number;
  /** Veces que el objetivo ha recibido esta interacción. */
  received: number;
}

export interface BirthdayEntry {
  day: number;
  month: number;
  lastAnnounced?: string;
}

export interface GuildSocialData {
  interactions: Record<string, InteractionStats>;
  /** Contador total por interacción, sin importar quién la haga. */
  totals: Record<string, number>;
  /** Contador por pareja + interacción, en clave `idMenor:idMayor:acción`. */
  pairs: Record<string, number>;
  birthdays: Record<string, BirthdayEntry>;
  birthdayChannelId?: string;
  confessionChannelId?: string;
}

function pairKey(a: string, b: string, action: string): string {
  return [a, b].sort().join(":") + ":" + action;
}

interface SocialFile {
  guilds: Record<string, GuildSocialData>;
}

const DATA_DIR = path.join(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "social.json");

let data: SocialFile = load();

function load(): SocialFile {
  try {
    if (!fs.existsSync(DATA_FILE)) return { guilds: {} };
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object") return { guilds: {} };
    return { guilds: parsed.guilds && typeof parsed.guilds === "object" ? parsed.guilds : {} };
  } catch (err) {
    console.error("[Social] No se pudo leer data/social.json:", err);
    return { guilds: {} };
  }
}

export function saveSocialData(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.error("[Social] No se pudo guardar data/social.json:", err);
  }
}

export function getGuildIds(): string[] {
  return Object.keys(data.guilds);
}

export function getGuildData(guildId: string): GuildSocialData {
  if (!data.guilds[guildId]) {
    data.guilds[guildId] = { interactions: {}, totals: {}, pairs: {}, birthdays: {} };
  }
  const guild = data.guilds[guildId];
  if (!guild.interactions || typeof guild.interactions !== "object") guild.interactions = {};
  if (!guild.totals || typeof guild.totals !== "object") guild.totals = {};
  if (!guild.pairs || typeof guild.pairs !== "object") guild.pairs = {};
  if (!guild.birthdays || typeof guild.birthdays !== "object") guild.birthdays = {};
  return guild;
}

export function recordInteraction(
  guildId: string,
  giverId: string,
  receiverId: string,
  action: string
): InteractionCounts {
  const guild = getGuildData(guildId);
  const giver =
    guild.interactions[giverId] ?? (guild.interactions[giverId] = { given: {}, received: {} });
  const receiver =
    guild.interactions[receiverId] ??
    (guild.interactions[receiverId] = { given: {}, received: {} });
  const key = pairKey(giverId, receiverId, action);

  giver.given[action] = (giver.given[action] ?? 0) + 1;
  receiver.received[action] = (receiver.received[action] ?? 0) + 1;
  guild.totals[action] = (guild.totals[action] ?? 0) + 1;
  guild.pairs[key] = (guild.pairs[key] ?? 0) + 1;
  saveSocialData();

  return {
    total: guild.totals[action],
    pair: guild.pairs[key],
    given: giver.given[action],
    received: receiver.received[action],
  };
}

export function recordSoloInteraction(
  guildId: string,
  userId: string,
  action: string
): InteractionCounts {
  const guild = getGuildData(guildId);
  const user =
    guild.interactions[userId] ??
    (guild.interactions[userId] = { given: {}, received: {} });

  user.given[action] = (user.given[action] ?? 0) + 1;
  guild.totals[action] = (guild.totals[action] ?? 0) + 1;
  saveSocialData();

  return {
    total: guild.totals[action],
    pair: 0,
    given: user.given[action],
    received: user.received[action] ?? 0,
  };
}

export function getInteractionCounts(
  guildId: string,
  giverId: string,
  receiverId: string,
  action: string
): InteractionCounts {
  const guild = getGuildData(guildId);
  const giver = guild.interactions[giverId];
  const receiver = guild.interactions[receiverId];
  const key = pairKey(giverId, receiverId, action);

  return {
    total: guild.totals[action] ?? 0,
    pair: guild.pairs[key] ?? 0,
    given: giver?.given[action] ?? 0,
    received: receiver?.received[action] ?? 0,
  };
}

export function getGuildTotals(guildId: string): Record<string, number> {
  return { ...getGuildData(guildId).totals };
}

export function getStats(guildId: string, userId: string): InteractionStats {
  const stats = getGuildData(guildId).interactions[userId];
  if (!stats) return { given: {}, received: {} };
  return { given: { ...stats.given }, received: { ...stats.received } };
}

export function getGuildInteractions(guildId: string): Record<string, InteractionStats> {
  return getGuildData(guildId).interactions;
}

export function setBirthday(guildId: string, userId: string, day: number, month: number): void {
  const guild = getGuildData(guildId);
  const existing = guild.birthdays[userId];
  const keepAnnouncement =
    existing && existing.day === day && existing.month === month ? existing.lastAnnounced : undefined;

  guild.birthdays[userId] = {
    day,
    month,
    ...(keepAnnouncement ? { lastAnnounced: keepAnnouncement } : {}),
  };
  saveSocialData();
}

export function removeBirthday(guildId: string, userId: string): boolean {
  const guild = getGuildData(guildId);
  if (!guild.birthdays[userId]) return false;
  delete guild.birthdays[userId];
  saveSocialData();
  return true;
}

export function getBirthdays(
  guildId: string
): Array<{ userId: string; day: number; month: number; lastAnnounced?: string }> {
  return Object.entries(getGuildData(guildId).birthdays).map(([userId, entry]) => ({
    userId,
    day: entry.day,
    month: entry.month,
    lastAnnounced: entry.lastAnnounced,
  }));
}

export function markBirthdayAnnounced(guildId: string, userId: string, dateKey: string): void {
  const guild = getGuildData(guildId);
  if (!guild.birthdays[userId]) return;
  guild.birthdays[userId].lastAnnounced = dateKey;
  saveSocialData();
}

export function setBirthdayChannel(guildId: string, channelId: string | null): void {
  const guild = getGuildData(guildId);
  if (channelId) guild.birthdayChannelId = channelId;
  else delete guild.birthdayChannelId;
  saveSocialData();
}

export function getBirthdayChannel(guildId: string): string | undefined {
  return getGuildData(guildId).birthdayChannelId;
}

export function setConfessionChannel(guildId: string, channelId: string | null): void {
  const guild = getGuildData(guildId);
  if (channelId) guild.confessionChannelId = channelId;
  else delete guild.confessionChannelId;
  saveSocialData();
}

export function getConfessionChannel(guildId: string): string | undefined {
  return getGuildData(guildId).confessionChannelId;
}
