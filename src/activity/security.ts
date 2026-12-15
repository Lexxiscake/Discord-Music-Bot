// ─────────────────────────────────────────────
// GUARDAS DE SEGURIDAD DE LA ACTIVIDAD
// ─────────────────────────────────────────────
// - Validación de URLs directas (anti-SSRF): bloquea localhost, IPs privadas,
//   rangos reservados y nombres internos.
// - Limitador de frecuencia por ventana deslizante (memoria).
// - Comparación de strings en tiempo constante para secretos internos.

import crypto from "crypto";

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home.arpa",
  ".corp",
  ".private",
  ".onion",
];

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

interface Cidr4 {
  base: number;
  bits: number;
}

const BLOCKED_V4: Cidr4[] = [
  { base: 0x00000000, bits: 8 }, // 0.0.0.0/8
  { base: 0x0a000000, bits: 8 }, // 10.0.0.0/8
  { base: 0x64400000, bits: 10 }, // 100.64.0.0/10 (CGNAT)
  { base: 0x7f000000, bits: 8 }, // 127.0.0.0/8
  { base: 0xa9fe0000, bits: 16 }, // 169.254.0.0/16
  { base: 0xac100000, bits: 12 }, // 172.16.0.0/12
  { base: 0xc0000000, bits: 24 }, // 192.0.0.0/24
  { base: 0xc0000200, bits: 24 }, // 192.0.2.0/24
  { base: 0xc0a80000, bits: 16 }, // 192.168.0.0/16
  { base: 0xc6120000, bits: 15 }, // 198.18.0.0/15
  { base: 0xc6336400, bits: 24 }, // 198.51.100.0/24
  { base: 0xcb007100, bits: 24 }, // 203.0.113.0/24
  { base: 0xe0000000, bits: 4 }, // 224.0.0.0/4 (multicast)
  { base: 0xf0000000, bits: 4 }, // 240.0.0.0/4 (reservado + broadcast)
];

function parseIpv4(host: string): number | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;

  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8) | octet;
  }

  return value >>> 0;
}

function isBlockedIpv4(host: string): boolean {
  const ip = parseIpv4(host);
  if (ip === null) return false;

  for (const cidr of BLOCKED_V4) {
    const mask = cidr.bits === 0 ? 0 : (0xffffffff << (32 - cidr.bits)) >>> 0;
    if ((ip & mask) === (cidr.base & mask)) return true;
  }

  return false;
}

function isBlockedIpv6(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!value) return false;

  // IPv4 mapeada: ::ffff:127.0.0.1 → Node la canonicaliza a ::ffff:7f00:1.
  if (value.startsWith("::ffff:")) {
    const tail = value.slice(7);

    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(tail)) return isBlockedIpv4(tail);

    const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexPair) {
      const hi = parseInt(hexPair[1], 16);
      const lo = parseInt(hexPair[2], 16);
      const dotted = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
      return isBlockedIpv4(dotted);
    }
  }

  if (value === "::" || value === "::1") return true;

  const first = value.split(":")[0];
  const group = parseInt(first || "0", 16);
  if (!Number.isFinite(group)) return false;

  if ((group & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
  if ((group & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  if ((group & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)

  return false;
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/**
 * Devuelve true si la URL es http(s) pública y no apunta a la red local.
 * No hace DNS: el servidor no descarga URLs directas, solo las sirve al
 * cliente, así que basta con bloquear destinos literales y nombres internos.
 */
export function isPublicHttpUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;

  if (BLOCKED_HOSTS.has(host)) return false;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;

  if (isIpLiteral(host)) {
    if (host.includes(":")) return !isBlockedIpv6(host);
    return !isBlockedIpv4(host);
  }

  // Nombres de una sola etiqueta (intranet) no son destinos públicos.
  if (!host.includes(".")) return false;

  // Puertos bajos reservados: evita sondear SSH/SMTP/etc. desde el cliente.
  if (url.port) {
    const port = Number(url.port);
    if (!Number.isFinite(port) || port <= 0) return false;
    if (port < 1024 && port !== 80 && port !== 443) return false;
  }

  return true;
}

/** Limita peticiones por clave en una ventana deslizante. */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  take(key: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    let entries = this.hits.get(key);

    if (!entries) {
      entries = [];
      this.hits.set(key, entries);
    }

    while (entries.length > 0 && entries[0] <= cutoff) entries.shift();

    if (entries.length >= this.limit) return false;

    entries.push(now);

    // Poda barata para que un atacante no haga crecer el mapa sin límite.
    if (this.hits.size > 5_000) {
      for (const [mapKey, values] of this.hits) {
        if (values.length === 0 || values[values.length - 1] <= cutoff) {
          this.hits.delete(mapKey);
        }
      }
    }

    return true;
  }
}

/** Comparación de secretos en tiempo constante (longitudes iguales). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}
