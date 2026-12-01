// ─────────────────────────────────────────────
// PANEL DE DEPURACIÓN TEMPORAL (sólo observa)
// ─────────────────────────────────────────────
// Botón fijo "Debug" + ?debug=1 + Ctrl+Shift+D + triple clic en el título (#player-title).
// NO cambia `playerMode`, no llama play/pause/playVideo, no toca `src`,
// no reordena nada de la reproducción.
//
// La petición de prueba a /yt-stream, /yt-mem y /yt NUNCA es automática:
// sólo al pulsar "Probar stream". GET + `AbortController`, `signal`, aborta
// al recibir headers. NO HEAD. Muestra status, content-type, content-length,
// accept-ranges y content-range.

export interface DebugSnapshot {
  /** "local" | "youtube". */
  playerMode: string;
  /** "stream" | "download" | "iframe". */
  youtubeMode: string;
  /** "local" | "direct" | "youtube" | null. */
  sourceType: string | null;
  /** Códec que el servidor dice haber enviado (`av01`/`vp09`/`avc1`/...). */
  codec?: string | null;
  /** MP4 en RAM disponible para clientes nuevos (streaming). */
  memSrc?: string | null;
  /** El cliente está reproduciendo el MP4 en RAM en vez del flujo. */
  usingMem?: boolean;
}

export interface InitDebugPanelOptions {
  videoEl: HTMLVideoElement;
  ytEl: HTMLIFrameElement;
  titleEl?: HTMLElement | null;
  getSnapshot: () => DebugSnapshot;
}

type ConsoleLevel = "log" | "warn" | "error";

interface PanelMessage {
  t: string;
  kind: string;
  level?: string;
  text: string;
}

interface VideoEvent {
  t: string;
  type: string;
  currentTime?: number;
  readyState?: number;
  networkState?: number;
  paused?: boolean;
  code?: number;
  message?: string;
  currentSrc?: string;
}

interface ProbeResult {
  url: string;
  ok: boolean;
  status: number | null;
  "content-type": string | null;
  "content-length": string | null;
  "accept-ranges": string | null;
  "content-range": string | null;
  error: string | null;
  t: string;
}

const MAX_MESSAGES = 20;
const MAX_VIDEO_EVENTS = 20;
const TRACKED_VIDEO_EVENTS = [
  "loadstart",
  "loadedmetadata",
  "canplay",
  "playing",
  "waiting",
  "stalled",
  "error",
] as const;

// Cadenas EXACTAS para videoEl.canPlayType(). No se modifica la reproducción.
const CODEC_TESTS = [
  'video/mp4; codecs="avc1.4d401f, mp4a.40.2"',
  'video/mp4; codecs="av01.0.08M.10, mp4a.40.2"',
  'video/mp4; codecs="vp09.00.40.08, mp4a.40.2"',
  'video/webm; codecs="vp9, opus"',
  'video/mp4; codecs="avc1.4d401f"',
  'audio/mp4; codecs="mp4a.40.2"',
] as const;

interface PlayErrorInfo {
  name: string;
  message: string;
}

const messages: PanelMessage[] = [];
const videoEvents: VideoEvent[] = [];
const probes = new Map<string, ProbeResult>();

let videoEl: HTMLVideoElement | null = null;
let ytEl: HTMLIFrameElement | null = null;
let getSnapshot: (() => DebugSnapshot) | null = null;
let panel: HTMLDivElement | null = null;
let visible = false;
let renderTimer: number | null = null;
let lastPlayError: PlayErrorInfo | null = null;

function now(): string {
  return new Date().toISOString().slice(11, 23);
}

function safeString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value instanceof Event) return value.type;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatArgs(args: unknown[]): string {
  return args.map((a) => safeString(a)).join(" ");
}

function pushMessage(kind: string, text: string, level?: string): void {
  messages.unshift({ t: now(), kind, level, text });
  if (messages.length > MAX_MESSAGES) messages.length = MAX_MESSAGES;
  scheduleRender();
}

function scheduleRender(): void {
  if (renderTimer !== null) return;
  renderTimer = window.setTimeout(() => {
    renderTimer = null;
    render();
  }, 50);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function tagCspOrYouTube(text: string): string | null {
  if (/\[CSP([/\]].*|\])?/i.test(text) || /Content-Security-Policy/i.test(text)) return "[CSP]";
  if (/\[YouTube\]/i.test(text)) return "[YouTube]";
  return null;
}

function patchConsole(): void {
  const levels: ConsoleLevel[] = ["log", "warn", "error"];

  for (const level of levels) {
    const original = console[level].bind(console);

    console[level] = (...args: unknown[]): void => {
      const text = formatArgs(args);
      pushMessage(tagCspOrYouTube(text) ?? `console.${level}`, text, level);
      original(...args);
    };
  }
}

function installWindowErrorHandlers(): void {
  const previous = window.onerror;

  window.onerror = (message, source, lineno, colno, error) => {
    pushMessage(
      "window.onerror",
      safeString({
        message: safeString(message),
        source,
        lineno,
        colno,
        error: error ? safeString(error) : null,
      }),
      "error"
    );

    previous?.(message, source, lineno, colno, error);
  };

  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    pushMessage("unhandledrejection", safeString({ reason: safeString(event.reason) }), "error");
  });

  window.addEventListener("securitypolicyviolation", (event: SecurityPolicyViolationEvent) => {
    pushMessage(
      "[CSP]",
      safeString({
        blockedURI: event.blockedURI,
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
        originalPolicy: event.originalPolicy,
        sourceFile: event.sourceFile,
        lineNumber: event.lineNumber,
        columnNumber: event.columnNumber,
        sample: event.sample,
        disposition: event.disposition,
        documentURI: event.documentURI,
      }),
      "error"
    );
  });
}

function trackVideoEvents(el: HTMLVideoElement): void {
  for (const type of TRACKED_VIDEO_EVENTS) {
    el.addEventListener(type, () => {
      const ev: VideoEvent = {
        t: now(),
        type,
        currentTime: Number.isFinite(el.currentTime) ? el.currentTime : undefined,
        readyState: el.readyState,
        networkState: el.networkState,
        paused: el.paused,
        currentSrc: el.currentSrc,
      };

      if (type === "error") {
        ev.code = el.error?.code;
        ev.message = el.error?.message ?? "";
      }

      videoEvents.unshift(ev);
      if (videoEvents.length > MAX_VIDEO_EVENTS) videoEvents.length = MAX_VIDEO_EVENTS;
      scheduleRender();
    });
  }
}

function rememberPlayError(err: unknown): void {
  lastPlayError = {
    name: err instanceof Error ? err.name : "unknown",
    message: err instanceof Error ? err.message : safeString(err),
  };
  scheduleRender();
}

/**
 * Observa el último rechazo/fallo de `<video>.play()`.
 * Llama SIEMPRE a la original, devuelve el MISMO Promise/resultado y no lo
 * traga; la app sigue pudiendo hacer `.then/.catch` como antes.
 */
function trackPlayErrors(el: HTMLVideoElement): void {
  const originalPlay = el.play;

  type PlayArgs = Parameters<HTMLVideoElement["play"]>;
  type PlayResult = ReturnType<HTMLVideoElement["play"]>;

  const patchedPlay = function (this: HTMLVideoElement, ...args: PlayArgs): PlayResult {
    let result: PlayResult;

    try {
      result = originalPlay.apply(this, args);
    } catch (err) {
      rememberPlayError(err);
      throw err; // no se traga; no se cambia reproducción
    }

    Promise.resolve(result).catch((err: unknown) => {
      rememberPlayError(err); // cadena aparte; no consume el Promise original
    });

    return result;
  };

  el.play = patchedPlay;
}

function canPlayTypeValue(el: HTMLVideoElement, mime: string): string {
  try {
    return el.canPlayType(mime);
  } catch {
    return "";
  }
}

function codecSection(el: HTMLVideoElement): string {
  const rows = CODEC_TESTS.map((test) => `
      <tr>
        <td>${escapeHtml(test)}</td>
        <td>${escapeHtml(canPlayTypeValue(el, test) || '""')}</td>
      </tr>`).join("");

  return `
    <div style="margin-top:8px;font-weight:700">Códecs</div>
    <div><b>navigator.userAgent</b>: ${escapeHtml(navigator.userAgent)}</div>
    <table style="border-collapse:collapse;margin-top:4px">
      <thead>
        <tr><th style="text-align:left">canPlayType string</th><th style="text-align:left">resultado</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function fallbackCopy(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0";
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, area.value.length);

  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

async function copyPanelText(): Promise<void> {
  if (!panel) return;

  const text = panel.innerText || panel.textContent || "";

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* fallback */
  }

  fallbackCopy(text);
}

function absolute(url: string): string {
  try {
    return new URL(url, window.location.origin).href;
  } catch {
    return url;
  }
}

function getYoutubeId(url: string): string | null {
  try {
    const u = new URL(url, window.location.origin);

    const mem = /^\/yt-mem\/([a-zA-Z0-9_-]{11})/.exec(u.pathname);
    if (mem?.[1]) return mem[1];

    const stream = /^\/yt-stream\/([a-zA-Z0-9_-]{11})/.exec(u.pathname);
    if (stream?.[1]) return stream[1];

    const yt = /^\/yt\/([a-zA-Z0-9_-]{11})/.exec(u.pathname);
    if (yt?.[1]) return yt[1];

    return u.searchParams.get("v");
  } catch {
    return null;
  }
}

// Sólo al pulsar "Probar stream". GET + signal; aborta al recibir headers.
async function probeUrl(url: string): Promise<ProbeResult> {
  const href = absolute(url);
  const controller = new AbortController();

  try {
    const res = await fetch(href, {
      method: "GET", // NO `HEAD`: /yt-stream es app.get y puede invocar el handler.
      cache: "no-store",
      credentials: "same-origin",
      redirect: "follow",
      signal: controller.signal,
    });

    const result: ProbeResult = {
      url: href,
      ok: res.ok,
      status: res.status,
      "content-type": res.headers.get("content-type"),
      "content-length": res.headers.get("content-length"),
      "accept-ranges": res.headers.get("accept-ranges"),
      "content-range": res.headers.get("content-range"),
      error: null,
      t: now(),
    };

    // No leemos el body; cortamos la respuesta tras headers.
    controller.abort();
    try {
      await res.body?.cancel();
    } catch {
      /* no leer body */
    }

    return result;
  } catch (err) {
    return {
      url: href,
      ok: false,
      status: null,
      "content-type": null,
      "content-length": null,
      "accept-ranges": null,
      "content-range": null,
      error: err instanceof Error ? `${err.name}: ${err.message}` : safeString(err),
      t: now(),
    };
  } finally {
    controller.abort();
  }
}

async function probeYtMedia(el: HTMLVideoElement): Promise<void> {
  const currentSrc = el.currentSrc || "";
  const id = getYoutubeId(currentSrc);
  const urls = new Set<string>();

  if (
    currentSrc.includes("/yt-mem/") ||
    currentSrc.includes("/yt-stream/") ||
    currentSrc.includes("/yt/")
  ) {
    urls.add(currentSrc);
  }

  if (id) {
    urls.add(`/yt-mem/${encodeURIComponent(id)}`);
    urls.add(`/yt-stream/${encodeURIComponent(id)}?t=0`);
    urls.add(`/yt/${encodeURIComponent(id)}`);
  }

  const list = [...urls];
  const results = await Promise.allSettled(list.map((u) => probeUrl(u)));

  list.forEach((url, i) => {
    const key = absolute(url);
    const r = results[i];

    probes.set(
      key,
      r.status === "fulfilled"
        ? r.value
        : {
            url: key,
            ok: false,
            status: null,
            "content-type": null,
            "content-length": null,
            "accept-ranges": null,
            "content-range": null,
            error: safeString(r.reason),
            t: now(),
          }
    );
  });

  scheduleRender();
}

function render(): void {
  if (!panel || !visible || !videoEl || !ytEl || !getSnapshot) return;

  const snap = getSnapshot();
  const err = videoEl.error;
  const probeList = [...probes.values()];

  panel.innerHTML = `
    <div style="font-weight:700;margin-bottom:6px">
      Debug Activity
      <span>
        <button data-debug-copy type="button" style="margin-left:6px">Copiar</button>
        <button data-debug-close type="button">✕</button>
      </span>
    </div>

    <div><b>playerMode</b>: ${escapeHtml(snap.playerMode)}</div>
    <div><b>youtubeMode</b>: ${escapeHtml(snap.youtubeMode)}</div>
    <div><b>sourceType</b>: ${escapeHtml(snap.sourceType ?? "null")}</div>
    <div><b>server codec</b>: ${escapeHtml(snap.codec ?? "null")}</div>
    <div><b>server memSrc</b>: ${escapeHtml(snap.memSrc ?? "null")}</div>
    <div><b>client usingMem</b>: ${String(Boolean(snap.usingMem))}</div>

    <div><b>videoEl.currentSrc</b>: ${escapeHtml(videoEl.currentSrc || "")}</div>
    <div><b>videoEl.src</b>: ${escapeHtml(videoEl.src || "")}</div>
    <div><b>readyState</b>: ${videoEl.readyState}</div>
    <div><b>networkState</b>: ${videoEl.networkState}</div>
    <div><b>paused</b>: ${String(videoEl.paused)}</div>
    <div><b>error.code</b>: ${escapeHtml(String(err?.code ?? ""))}</div>
    <div><b>error.message</b>: ${escapeHtml(err?.message ?? "")}</div>
    <div><b>último error de play().name</b>: ${escapeHtml(lastPlayError?.name ?? "")}</div>
    <div><b>último error de play().message</b>: ${escapeHtml(lastPlayError?.message ?? "")}</div>
    <div><b>ytEl.src</b>: ${escapeHtml(ytEl.src || "")}</div>
    <div><b>ytEl.allow</b>: ${escapeHtml(ytEl.allow || "")}</div>

    ${codecSection(videoEl)}

    <div style="margin-top:8px">
      <button data-debug-probe type="button">Probar stream</button>
      <span style="opacity:.7"> GET + abort; no automático; no HEAD</span>
    </div>
    <div style="margin-top:4px;font-weight:700">/yt-stream · /yt-mem · /yt</div>
    <pre style="white-space:pre-wrap;max-height:120px;overflow:auto;margin:4px 0">${escapeHtml(JSON.stringify(probeList, null, 1))}</pre>

    <div style="margin-top:8px;font-weight:700">video events (last ${MAX_VIDEO_EVENTS})</div>
    <pre style="white-space:pre-wrap;max-height:130px;overflow:auto;margin:4px 0">${escapeHtml(JSON.stringify(videoEvents, null, 1))}</pre>

    <div style="margin-top:8px;font-weight:700">console + window.onerror + unhandledrejection + [CSP] + [YouTube] (last ${MAX_MESSAGES})</div>
    <pre style="white-space:pre-wrap;max-height:150px;overflow:auto;margin:4px 0">${escapeHtml(JSON.stringify(messages, null, 1))}</pre>
  `;

  panel.querySelector("[data-debug-copy]")?.addEventListener("click", () => {
    void copyPanelText();
  });
  panel.querySelector("[data-debug-close]")?.addEventListener("click", () => setVisible(false));
  panel.querySelector("[data-debug-probe]")?.addEventListener("click", () => {
    if (videoEl) void probeYtMedia(videoEl); // sólo al pulsar
  });
}

function setVisible(next: boolean): void {
  visible = next;
  if (!panel) return;
  panel.style.display = visible ? "block" : "none";
  render();
}

function ensurePanel(): void {
  if (panel) return;

  const existingPanel = document.getElementById("aiko-debug-panel");
  if (existingPanel instanceof HTMLDivElement) {
    panel = existingPanel;
    return;
  }

  panel = document.createElement("div");
  panel.id = "aiko-debug-panel";
  panel.setAttribute("aria-label", "Panel de depuración");
  panel.style.cssText = [
    "position:fixed",
    "right:8px",
    "bottom:8px",
    "z-index:2147483647",
    "max-width:min(560px,calc(100vw - 16px))",
    "max-height:70vh",
    "overflow:auto",
    "background:rgba(0,0,0,.88)",
    "color:#fff",
    "font:11px/1.35 ui-monospace,SFMono-Regular,Consolas,monospace",
    "padding:8px",
    "border:1px solid #666",
    "border-radius:8px",
    "display:none",
    "pointer-events:auto",
  ].join(";");

  document.body.appendChild(panel);
}

/** Botón fijo en esquina inferior derecha; no requiere tocar la URL. */
function ensureDebugButton(): void {
  const existing = document.getElementById("aiko-debug-button");
  if (existing) return; // no duplicar botón ni listeners

  const button = document.createElement("button");
  button.id = "aiko-debug-button";
  button.type = "button";
  button.textContent = "Debug";
  button.setAttribute("aria-label", "Abrir panel de depuración");
  button.title = "Debug (Ctrl+Shift+D)";
  button.style.cssText = [
    "position:fixed",
    "right:8px",
    "bottom:8px",
    "z-index:2147483647",
    "padding:6px 10px",
    "background:rgba(0,0,0,.9)",
    "color:#fff",
    "border:1px solid #888",
    "border-radius:6px",
    "font:11px ui-monospace,SFMono-Regular,Consolas,monospace",
    "cursor:pointer",
    "pointer-events:auto",
  ].join(";");

  button.addEventListener("click", () => setVisible(!visible));
  document.body.appendChild(button);
}

export function initDebugPanel(opts: InitDebugPanelOptions): void {
  videoEl = opts.videoEl;
  ytEl = opts.ytEl;
  getSnapshot = opts.getSnapshot;

  ensurePanel();
  ensureDebugButton();
  patchConsole();
  installWindowErrorHandlers();
  trackVideoEvents(opts.videoEl);
  trackPlayErrors(opts.videoEl);

  let clicks = 0;
  let clickTimer: number | null = null;

  opts.titleEl?.addEventListener("click", () => {
    clicks += 1;

    if (clickTimer !== null) window.clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => {
      clicks = 0;
      clickTimer = null;
    }, 500);

    if (clicks >= 3) {
      clicks = 0;
      if (clickTimer !== null) window.clearTimeout(clickTimer);
      clickTimer = null;
      setVisible(!visible);
    }
  });

  const debug = new URLSearchParams(window.location.search).get("debug") === "1";
  setVisible(debug);

  // Ctrl+Shift+D abre/cierra sin tocar la URL; no se registra duplicado.
  window.addEventListener("keydown", (event: KeyboardEvent) => {
    if (!event.ctrlKey || !event.shiftKey) return;
    if (event.key !== "D" && event.key !== "d") return;
    if (event.repeat) return;

    event.preventDefault();
    event.stopPropagation();
    setVisible(!visible);
  });

  // Refresco sólo de lectura; no toca reproducción.
  window.setInterval(() => {
    if (visible) render();
  }, 500);
}
