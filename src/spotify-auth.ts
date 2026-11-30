import dotenv from "dotenv";
dotenv.config();

import http from "http";
import fs from "fs";
import path from "path";
import { randomBytes } from "crypto";

const nodeFetch = require("node-fetch");

const CLIENT_ID     = process.env.SPOTIFY_CLIENT_ID?.trim();
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET?.trim();
const REDIRECT_URI  =
  process.env.SPOTIFY_REDIRECT_URI?.trim() || "http://127.0.0.1:8888/callback";

const SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-read-private",
];

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(
    "❌ Faltan SPOTIFY_CLIENT_ID y/o SPOTIFY_CLIENT_SECRET en .env"
  );
  process.exit(1);
}

const redirect = new URL(REDIRECT_URI);
const port     = Number(redirect.port || 80);
const state    = randomBytes(16).toString("hex");

const authUrl = new URL("https://accounts.spotify.com/authorize");
authUrl.searchParams.set("response_type", "code");
authUrl.searchParams.set("client_id", CLIENT_ID);
authUrl.searchParams.set("scope", SCOPES.join(" "));
authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
authUrl.searchParams.set("state", state);

console.log("──────────────────────────────────────────────────────────────");
console.log(" Autorización de Spotify (una sola vez)");
console.log("──────────────────────────────────────────────────────────────");
console.log("");
console.log("1. En https://developer.spotify.com/dashboard abre tu app.");
console.log("2. En 'Redirect URIs' añade exactamente:");
console.log(`   ${REDIRECT_URI}`);
console.log("3. Abre esta URL en el navegador y autoriza la app:");
console.log("");
console.log(authUrl.toString());
console.log("");
console.log(`Esperando el callback en ${REDIRECT_URI} ...`);
console.log("──────────────────────────────────────────────────────────────");

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);

    if (url.pathname !== redirect.pathname) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Ruta no encontrada.");
      return;
    }

    const error = url.searchParams.get("error");
    if (error) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`❌ Autorización cancelada: ${error}`);
      console.error(`❌ Spotify devolvió: ${error}`);
      server.close();
      process.exit(1);
    }

    if (url.searchParams.get("state") !== state) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("❌ state inválido. Vuelve a ejecutar npm run spotify-auth.");
      console.error("❌ state inválido.");
      server.close();
      process.exit(1);
    }

    const code = url.searchParams.get("code");
    if (!code) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("❌ Falta el código de autorización.");
      server.close();
      process.exit(1);
    }

    const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");

    const tokenRes = await nodeFetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type:   "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
      }).toString(),
    });

    const data: any = await tokenRes.json().catch(() => ({}));

    if (!tokenRes.ok || !data.refresh_token) {
      console.error("❌ No se pudo obtener el refresh token:", data);
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("❌ Error intercambiando el código. Revisa la consola.");
      server.close();
      process.exit(1);
    }

    const envPath = path.resolve(process.cwd(), ".env");
    const line    = `SPOTIFY_REFRESH_TOKEN=${data.refresh_token}`;
    let content   = fs.existsSync(envPath)
      ? fs.readFileSync(envPath, "utf8")
      : "";

    if (/^SPOTIFY_REFRESH_TOKEN=.*$/m.test(content)) {
      content = content.replace(/^SPOTIFY_REFRESH_TOKEN=.*$/m, line);
    } else {
      content = content.trimEnd() + "\n\n# Spotify OAuth (generado por npm run spotify-auth)\n" + line + "\n";
    }

    fs.writeFileSync(envPath, content, "utf8");

    console.log("");
    console.log("✅ Autorización completada.");
    console.log("✅ SPOTIFY_REFRESH_TOKEN guardado en .env");
    console.log("   Reinicia el bot para que use la Web API con tu cuenta.");

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      "<h1>✅ Autorización completada</h1>" +
      "<p>Ya puedes cerrar esta pestaña y volver a la consola.</p>"
    );

    server.close();
    process.exit(0);
  } catch (err) {
    console.error("❌ Error en el callback:", err);
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("❌ Error interno. Revisa la consola.");
  }
});

server.listen(port, redirect.hostname, () => {
  console.log(`Servidor local escuchando en http://${redirect.hostname}:${port}`);
});

// Evita dejar el proceso colgado si nadie completa la autorización.
const authTimeout = setTimeout(() => {
  console.error("⏱ Tiempo de espera agotado (60 min). Vuelve a ejecutar npm run spotify-auth.");
  server.close();
  process.exit(1);
}, 60 * 60 * 1000);

authTimeout.unref?.();
