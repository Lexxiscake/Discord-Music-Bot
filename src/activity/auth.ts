// ─────────────────────────────────────────────
// AUTENTICACIÓN DE LA ACTIVIDAD
// ─────────────────────────────────────────────
// Flujo:
//   1. El cliente pide un `code` a Discord con `discordSdk.commands.authorize`.
//   2. El servidor canjea ese `code` por un access token usando el
//      `client_secret` (que NUNCA sale del backend).
//   3. Con el access token se obtiene el usuario (`/users/@me`) y, con el
//      token del bot, se consulta la instancia de la Activity
//      (`/applications/{app}/activity-instances/{id}`).
//   4. Solo si el usuario aparece en `users` de esa instancia se emite una
//      sesión firmada. El `guildId` sale de `location.guild_id`, NUNCA de lo
//      que mande el cliente.
//
// Los tokens son HMAC-SHA256 sin estado: cabecera + payload + firma. La
// sesión dura minutos/horas (configurable) y el token de medios es aún más
// corto porque viaja en la URL de <video> (que no permite cabeceras).

import crypto from "crypto";

const DISCORD_API = "https://discord.com/api/v10";
const TOKEN_VERSION = 1;

export type TokenKind = "session" | "media";

export interface ActivitySession {
  userId: string;
  guildId: string;
  instanceId: string;
  channelId: string | null;
  expiresAt: number;
}

interface TokenPayload {
  v: number;
  k: TokenKind;
  e: number;
  u: string;
  g: string;
  i?: string;
  c?: string;
}

export class ActivityAuthError extends Error {
  readonly status: number;

  constructor(message: string, status = 401) {
    super(message);
    this.name = "ActivityAuthError";
    this.status = status;
  }
}

// ─────────────────────────────────────────────
// CONFIGURACIÓN
// ─────────────────────────────────────────────

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

function sessionTtlMs(): number {
  return envInt("ACTIVITY_SESSION_TTL_MIN", 90, 5, 480) * 60_000;
}

function mediaTtlMs(): number {
  return envInt("ACTIVITY_MEDIA_TOKEN_TTL_MIN", 20, 1, 120) * 60_000;
}

let cachedSecret: string | null = null;

function signingSecret(): string {
  if (cachedSecret) return cachedSecret;

  const configured = process.env.ACTIVITY_SESSION_SECRET?.trim();
  if (configured && configured.length >= 32) {
    cachedSecret = configured;
    return cachedSecret;
  }

  if (configured) {
    console.warn(
      "[Activity] ACTIVITY_SESSION_SECRET es demasiado corto (mínimo 32 caracteres); " +
        "se usa uno aleatorio para este arranque."
    );
  }

  // Si no hay secreto válido, uno aleatorio por arranque. El servidor ya
  // avisa al iniciar; aquí no se repite para no spamear los logs.
  cachedSecret = crypto.randomBytes(32).toString("hex");
  return cachedSecret;
}

function appId(): string {
  const id = (process.env.CLIENT_ID ?? "").trim();
  if (!/^\d{5,25}$/.test(id)) {
    throw new ActivityAuthError(
      "Falta CLIENT_ID en el servidor: no se puede verificar la Activity.",
      500
    );
  }
  return id;
}

function botToken(): string {
  const token = (process.env.DISCORD_TOKEN ?? "").trim();
  if (!token) {
    throw new ActivityAuthError(
      "Falta DISCORD_TOKEN en el servidor: no se puede verificar la Activity.",
      500
    );
  }
  return token;
}

// ─────────────────────────────────────────────
// TOKENS FIRMADOS (HMAC-SHA256)
// ─────────────────────────────────────────────

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

function sign(payload: TokenPayload): string {
  const body = base64url(JSON.stringify(payload));
  const mac = crypto
    .createHmac("sha256", signingSecret())
    .update(body)
    .digest("base64url");

  return `aiko${TOKEN_VERSION}_${body}.${mac}`;
}

function parseTokenPayload(token: string): TokenPayload | null {
  if (typeof token !== "string" || token.length < 20 || token.length > 4096) {
    return null;
  }

  const prefix = `aiko${TOKEN_VERSION}_`;
  if (!token.startsWith(prefix)) return null;

  const rest = token.slice(prefix.length);
  const dot = rest.indexOf(".");
  if (dot <= 0) return null;

  const body = rest.slice(0, dot);
  const receivedMac = rest.slice(dot + 1);
  if (!body || !receivedMac) return null;

  const expectedMac = crypto
    .createHmac("sha256", signingSecret())
    .update(body)
    .digest("base64url");

  const a = Buffer.from(receivedMac);
  const b = Buffer.from(expectedMac);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (!payload || typeof payload !== "object") return null;
  if (payload.v !== TOKEN_VERSION) return null;
  if (payload.k !== "session" && payload.k !== "media") return null;
  if (!Number.isFinite(payload.e) || payload.e <= Date.now()) return null;
  if (!isSnowflake(payload.u) || !isSnowflake(payload.g)) return null;

  return payload;
}

function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^\d{5,25}$/.test(value);
}

/** Crea una sesión firmada a partir de una sesión ya verificada. */
export function issueSessionToken(session: ActivitySession): {
  token: string;
  expiresAt: number;
} {
  const expiresAt = Math.min(session.expiresAt, Date.now() + sessionTtlMs());

  return {
    token: sign({
      v: TOKEN_VERSION,
      k: "session",
      e: expiresAt,
      u: session.userId,
      g: session.guildId,
      i: session.instanceId,
      ...(session.channelId ? { c: session.channelId } : {}),
    }),
    expiresAt,
  };
}

/** Token corto para /yt* (viaja en la URL del <video>). */
export function issueMediaToken(session: ActivitySession): {
  token: string;
  expiresAt: number;
} {
  const expiresAt = Date.now() + mediaTtlMs();

  return {
    token: sign({
      v: TOKEN_VERSION,
      k: "media",
      e: expiresAt,
      u: session.userId,
      g: session.guildId,
      i: session.instanceId,
    }),
    expiresAt,
  };
}

/** Verifica un token y exige que sea del tipo indicado. */
export function verifyActivityToken(
  token: string | null | undefined,
  kind: TokenKind
): ActivitySession | null {
  if (!token) return null;

  const payload = parseTokenPayload(token);
  if (!payload || payload.k !== kind) return null;

  return {
    userId: payload.u,
    guildId: payload.g,
    instanceId: payload.i ?? "",
    channelId: payload.c ?? null,
    expiresAt: payload.e,
  };
}

// ─────────────────────────────────────────────
// DISCORD: OAUTH2 + INSTANCIA
// ─────────────────────────────────────────────

async function discordFetch(
  url: string,
  init: RequestInit,
  timeoutMs = 8_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function exchangeCode(code: string): Promise<string> {
  const secret = (process.env.DISCORD_CLIENT_SECRET ?? "").trim();
  if (!secret) {
    throw new ActivityAuthError(
      "Falta DISCORD_CLIENT_SECRET en el servidor: no se puede canjear el código.",
      500
    );
  }

  const body = new URLSearchParams({
    client_id: appId(),
    client_secret: secret,
    grant_type: "authorization_code",
    code,
  });

  let res: Response;
  try {
    res = await discordFetch(`${DISCORD_API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (err) {
    console.warn("[Activity] El canje del código falló (red):", (err as Error).message);
    throw new ActivityAuthError("No se pudo contactar con Discord.", 502);
  }

  if (!res.ok) {
    // Nunca se registra el código ni la respuesta completa (puede contener tokens).
    console.warn(`[Activity] Discord rechazó el código OAuth2 (HTTP ${res.status}).`);
    throw new ActivityAuthError("Discord rechazó el inicio de sesión.", 401);
  }

  const data = (await res.json().catch(() => null)) as { access_token?: unknown } | null;
  const accessToken = typeof data?.access_token === "string" ? data.access_token : "";

  if (!accessToken) {
    throw new ActivityAuthError("Discord no devolvió un token válido.", 502);
  }

  return accessToken;
}

async function fetchUserId(accessToken: string): Promise<string> {
  let res: Response;
  try {
    res = await discordFetch(`${DISCORD_API}/users/@me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    console.warn("[Activity] /users/@me falló (red):", (err as Error).message);
    throw new ActivityAuthError("No se pudo contactar con Discord.", 502);
  }

  if (!res.ok) {
    throw new ActivityAuthError("El token de Discord no es válido.", 401);
  }

  const data = (await res.json().catch(() => null)) as { id?: unknown } | null;
  if (!isSnowflake(data?.id)) {
    throw new ActivityAuthError("Discord no devolvió un usuario válido.", 502);
  }

  return data.id;
}

interface ActivityInstance {
  application_id?: unknown;
  instance_id?: unknown;
  users?: unknown;
  location?: {
    guild_id?: unknown;
    channel_id?: unknown;
  } | null;
}

async function fetchActivityInstance(instanceId: string): Promise<ActivityInstance> {
  const app = appId();
  const token = botToken();

  let res: Response;
  try {
    res = await discordFetch(
      `${DISCORD_API}/applications/${encodeURIComponent(app)}/activity-instances/${encodeURIComponent(instanceId)}`,
      { headers: { Authorization: `Bot ${token}` } }
    );
  } catch (err) {
    console.warn("[Activity] La verificación de instancia falló (red):", (err as Error).message);
    throw new ActivityAuthError("No se pudo verificar la Activity.", 502);
  }

  if (!res.ok) {
    console.warn(
      `[Activity] Discord no reconoce la instancia ${instanceId.slice(0, 24)}… (HTTP ${res.status}).`
    );
    throw new ActivityAuthError("La Activity ya no está activa.", 401);
  }

  const data = (await res.json().catch(() => null)) as ActivityInstance | null;
  if (!data || typeof data !== "object") {
    throw new ActivityAuthError("La instancia de la Activity no es válida.", 502);
  }

  return data;
}

function validateInstanceId(instanceId: string): string {
  const value = instanceId.trim();
  if (
    value.length < 4 ||
    value.length > 200 ||
    !/^[A-Za-z0-9._:-]+$/.test(value)
  ) {
    throw new ActivityAuthError("Instancia de Activity inválida.", 400);
  }
  return value;
}

/**
 * Verifica el código OAuth2 + la instancia y devuelve una sesión firmada.
 * El guild SIEMPRE sale de la respuesta de Discord.
 */
export async function createActivitySession(
  code: string,
  instanceId: string
): Promise<{ session: ActivitySession; token: string; expiresAt: number }> {
  const cleanCode = typeof code === "string" ? code.trim() : "";
  if (
    cleanCode.length < 8 ||
    cleanCode.length > 512 ||
    !/^[\x21-\x7e]+$/.test(cleanCode)
  ) {
    throw new ActivityAuthError("Código de autorización inválido.", 400);
  }

  const instance = validateInstanceId(
    typeof instanceId === "string" ? instanceId : ""
  );

  const accessToken = await exchangeCode(cleanCode);
  const userId = await fetchUserId(accessToken);
  const activity = await fetchActivityInstance(instance);

  // El usuario debe estar realmente conectado a ESA instancia.
  const users = Array.isArray(activity.users) ? activity.users : [];
  if (!users.some((id) => String(id) === userId)) {
    console.warn(
      `[Activity] El usuario ${userId} no pertenece a la instancia ${instance.slice(0, 24)}…`
    );
    throw new ActivityAuthError("No estás dentro de esta Activity.", 403);
  }

  const guildId = activity.location?.guild_id;
  if (!isSnowflake(guildId)) {
    throw new ActivityAuthError(
      "Esta Activity no está asociada a un servidor.",
      403
    );
  }

  const channelId =
    typeof activity.location?.channel_id === "string" &&
    /^\d{5,25}$/.test(activity.location.channel_id)
      ? activity.location.channel_id
      : null;

  const session: ActivitySession = {
    userId,
    guildId,
    instanceId: instance,
    channelId,
    expiresAt: Date.now() + sessionTtlMs(),
  };

  const issued = issueSessionToken(session);

  console.log(
    `[Activity] Sesión verificada: usuario ${userId} en guild ${guildId} ` +
      `(instancia ${instance.slice(0, 24)}…)`
  );

  return { session, ...issued };
}
