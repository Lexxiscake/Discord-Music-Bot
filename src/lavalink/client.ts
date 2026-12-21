import { Shoukaku, Connectors } from "shoukaku";
import { Client } from "discord.js";

export function createLavalinkClient(client: Client) {
  console.log("🧩 Iniciando Shoukaku v4...");

  const shoukaku = new Shoukaku(
    new Connectors.DiscordJS(client),
    [
      {
        name: "main",
        url: `${process.env.LAVALINK_HOST || "localhost"}:${process.env.LAVALINK_PORT || "2333"}`,
        auth: process.env.LAVALINK_PASSWORD || "youshallnotpass",
      },
    ],
    {
      // Lavalink tarda ~30s en arrancar en la Pi; con los valores por
      // defecto (3 intentos x 5s) el nodo se rendía antes de que el
      // servidor volviera y el bot quedaba sin conexión ni voz.
      reconnectTries: 60,
      reconnectInterval: 5,
      // Reanudar la sesión/players tras una caída o reinicio de Lavalink.
      resume: true,
      resumeTimeout: 120,
      resumeByLibrary: true,
    }
  );

  shoukaku.on("ready", (name) => {
    console.log(`✅ Lavalink conectado: ${name}`);
  });

  shoukaku.on("error", (name, error) => {
    console.error(`❌ Error Lavalink (${name})`);
    console.error(error);
  });

  shoukaku.on("close", (name, code, reason) => {
    console.log(`⚠ Lavalink cerrado (${name})`);
    console.log(code, reason);
  });

  shoukaku.on("disconnect", (name, count) => {
    console.log(`🔌 Lavalink desconectado (${name}) intento ${count}`);
  });

  return shoukaku;
}