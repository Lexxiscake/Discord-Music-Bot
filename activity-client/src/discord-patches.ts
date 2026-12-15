// ─────────────────────────────────────────────
// patchUrlMappings + logging de CSP/fetch
// ─────────────────────────────────────────────
// Discord Activities sirven la app en un origen propio y bloquean peticiones
// a dominios externos por CSP. El SDK `patchUrlMappings` reescribe fetch /
// XHR / WebSocket / `src` para que pasen por `/.proxy/<prefix>/...`, y el
// Developer Portal hace el proxy real a los `target`.
//
// NOTA: lo que ocurre DENTRO del iframe de YouTube no lo puede parchear el
// SDK (iframe cross-origin). Esas peticiones dependen 100% de los URL
// Mappings del Developer Portal. Ver lista en `DISCORD_PORTAL_MAPPINGS`.

import { patchUrlMappings } from "@discord/embedded-app-sdk";

export interface UrlMapping {
  /** Prefijo local, p. ej. "/.proxy/youtube" o "/youtube". */
  prefix: string;
  /** URL externa destino, p. ej. "https://www.youtube.com". */
  target: string;
}

/**
 * Mappings que `patchUrlMappings` aplica en el nivel superior de la app.
 * `prefix` es la ruta local; `target` es a dónde proxifica Discord.
 * DEBE coincidir con lo configurado en el Developer Portal.
 */
export const APP_URL_MAPPINGS: UrlMapping[] = [
  // `target` sin protocolo (Discord lo prefiere; el SDK añade https://).
  { prefix: "/.proxy/youtube", target: "www.youtube.com" },
  { prefix: "/.proxy/youtube-nocookie", target: "www.youtube-nocookie.com" },
  { prefix: "/.proxy/gstatic", target: "www.gstatic.com" },
  { prefix: "/.proxy/ytimg", target: "i.ytimg.com" },
  { prefix: "/.proxy/yt3", target: "yt3.ggpht.com" },
  { prefix: "/.proxy/google", target: "www.google.com" },
  { prefix: "/.proxy/googlevideo", target: "www.googlevideo.com" },
];

/**
 * URL Mappings EXACTOS para el Developer Portal
 * (Settings → URL Mappings de la Activity). prefix → target.
 * `prefix` sin `/.proxy/`, Discord añade `/.proxy/<prefix>`.
 * Se incluye `*.googlevideo.com` porque los segmentos de vídeo van a hosts
 * `rrN---sn-XXXX.googlevideo.com` que cambian; si el Portal no admite
 * wildcards, el embed de YouTube no podrá traer el vídeo (entonces conviene
 * el modo servido por el bot). 
 */
export const DISCORD_PORTAL_MAPPINGS: UrlMapping[] = [
  { prefix: "youtube", target: "www.youtube.com" },
  { prefix: "youtube-nocookie", target: "www.youtube-nocookie.com" },
  { prefix: "gstatic", target: "www.gstatic.com" },
  { prefix: "ytimg", target: "i.ytimg.com" },
  { prefix: "yt3", target: "yt3.ggpht.com" },
  { prefix: "google", target: "www.google.com" },
  { prefix: "googlevideo", target: "*.googlevideo.com" },
  { prefix: "googlevideo-www", target: "www.googlevideo.com" },
];

let installed = false;

/** Llamar DESPUÉS de `discordSdk.ready()`. */
export function applyUrlMappings(mappings: UrlMapping[] = APP_URL_MAPPINGS): void {
  if (typeof window === "undefined") return;
  if (installed) return;
  installed = true;

  try {
    patchUrlMappings(mappings, {
      patchFetch: true,
      patchWebSocket: false, // no tocar nuestro WS de la Activity
      patchXhr: true,
      patchSrcAttributes: true,
    });
    console.info("[Discord] patchUrlMappings aplicado", mappings);
  } catch (err) {
    console.error("[Discord] patchUrlMappings falló", err);
  }

  installCspAndFetchLogging();
  wrapFetchForLogging();
}

/** Redacta los valores de query (tokens incluidos) antes de loguear una URL. */
function safeReason(reason: unknown): unknown {
  if (reason instanceof Error) {
    return { name: reason.name, message: scrubUrlParams(reason.message) };
  }
  if (typeof reason === "string") return scrubUrlParams(reason);
  return reason;
}

function scrubUrlParams(url: string | null): string | null {
  if (!url) return url;
  try {
    const parsed = new URL(url, window.location.origin);
    for (const key of [...parsed.searchParams.keys()]) {
      parsed.searchParams.set(key, "[redacted]");
    }
    return parsed.toString();
  } catch {
    return url.replace(/([?&][^=]+=)[^&]*/g, "$1[redacted]");
  }
}

function installCspAndFetchLogging(): void {
  window.addEventListener("securitypolicyviolation", (event) => {
    console.error("[CSP] Violación de Content-Security-Policy", {
      blockedURI: scrubUrlParams(event.blockedURI || null),
      violatedDirective: event.violatedDirective,
      effectiveDirective: event.effectiveDirective,
      originalPolicy: event.originalPolicy,
      sourceFile: event.sourceFile,
      lineNumber: event.lineNumber,
      columnNumber: event.columnNumber,
      sample: event.sample,
      disposition: event.disposition,
      documentURI: scrubUrlParams(event.documentURI || null),
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    console.error("[CSP/fetch] unhandledrejection (posible bloqueo CSP)", safeReason(event.reason));
  });

  // Errores de carga de recursos (script, img, iframe, media, stylesheet).
  window.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (target && target instanceof HTMLElement) {
        const isMedia =
          target.tagName === "VIDEO" || target.tagName === "AUDIO";
        const mediaError =
          isMedia && target instanceof HTMLMediaElement ? target.error : null;
        const src =
          (target as HTMLScriptElement).src ||
          (target as HTMLIFrameElement).src ||
          (target as HTMLImageElement).src ||
          (target as HTMLLinkElement).href ||
          (target as HTMLMediaElement).currentSrc ||
          null;

        if (isMedia && mediaError) {
          // Falso positivo CSP: el evento `error` de media + `videoEl.error`
          // puede ser decoder (MEDIA_ERR_SRC_NOT_SUPPORTED/DECODER_ERROR...).
          console.error("[media] error de decoder/red, no CSP", {
            tag: target.tagName,
            src: scrubUrlParams(src),
            code: mediaError.code,
            message: mediaError.message,
            readyState:
              target instanceof HTMLMediaElement ? target.readyState : undefined,
            networkState:
              target instanceof HTMLMediaElement ? target.networkState : undefined,
          });
        } else {
          console.error("[CSP/resource] fallo de carga", {
            tag: target.tagName,
            src: scrubUrlParams(src),
          });
        }
      } else {
        console.error("[resource] error", event.message, event.filename, event.lineno, event.colno);
      }
    },
    true
  );
}

function wrapFetchForLogging(): void {
  const patched = window.fetch;
  if (typeof patched !== "function") return;

  const wrapped: typeof window.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input instanceof Request
            ? input.url
            : String(input);

    try {
      return await patched.call(window, input, init);
    } catch (err) {
      // Un bloqueo por CSP suele rechazar con TypeError sin respuesta.
      console.error("[CSP/fetch] fetch bloqueado o fallido", { url: scrubUrlParams(url), error: err });
      throw err;
    }
  };

  window.fetch = wrapped;
}
