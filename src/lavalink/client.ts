import { Shoukaku, Connectors } from "shoukaku";
import { Client } from "discord.js";

export function createLavalinkClient(client: Client) {
  console.log("🧩 Iniciando Shoukaku v4...");

  const lavalinkUrl = `${process.env.LAVALINK_HOST || "localhost"}:${process.env.LAVALINK_PORT || "2333"}`;
  const lavalinkAuth = process.env.LAVALINK_PASSWORD || "youshallnotpass";

  const shoukaku = new Shoukaku(
    new Connectors.DiscordJS(client),
    [
      {
        name: "main",
        url: lavalinkUrl,
        auth: lavalinkAuth,
      },
    ],
    {
      // Lavalink tarda ~30s en arrancar en la Pi; con los valores por
      // defecto (3 intentos x 5s) el nodo se rendía antes de que el
      // servidor volviera y el bot quedaba sin conexión ni voz.
      // OJO: sin `resume` de sesión — no sobrevive a un reinicio del
      // servidor y bloqueaba la reconexión; basta la reanudación por
      // librería (re-une los players a la sesión nueva).
      reconnectTries: 60,
      reconnectInterval: 5,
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

  // Vigía de reconexión: Shoukaku 4.3.0, cuando agota los reintentos,
  // borra el nodo del pool y no lo recrea nunca (el bot quedaba sin
  // Lavalink hasta reiniciar el proceso). Si el nodo desaparece del
  // mapa, se vuelve a añadir: addNode lo reconecta automáticamente.
  const watchdog = setInterval(() => {
    try {
      if (client.isReady() && !shoukaku.nodes.has("main")) {
        console.log("[Lavalink] Nodo ausente en el pool — re-añadiendo…");
        shoukaku.addNode({ name: "main", url: lavalinkUrl, auth: lavalinkAuth });
      }
    } catch (err) {
      console.warn("[Lavalink] Vigía de reconexión:", err);
    }
  }, 5_000);
  watchdog.unref?.();

  return shoukaku;
}