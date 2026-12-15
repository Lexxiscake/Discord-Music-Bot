import dotenv from "dotenv";
dotenv.config();

import { REST, Routes, SlashCommandBuilder } from "discord.js";
import { socialCommandDefinitions } from "./social/definitions";
import { helpCommandDefinition } from "./help/help";
import { panelCommandDefinition } from "./music/panelDefinition";
import { clipCommandDefinition } from "./music/clip";

const musicCommands = [
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Comprueba si el bot responde"),

  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Reproduce una canción o playlist")
    .addStringOption((opt) =>
      opt.setName("query")
        .setDescription("URL de YouTube/Spotify o nombre de canción")
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Salta la canción actual"),

  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Para la música y limpia la cola"),

  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Muestra las canciones en cola"),

  new SlashCommandBuilder()
    .setName("nowplaying")
    .setDescription("Muestra la canción actual con barra de progreso"),

  new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pausa la canción actual"),

  new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Reanuda la canción pausada"),

  new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Salta a un momento específico de la canción")
    .addStringOption((opt) =>
      opt.setName("position")
        .setDescription("Posición en formato 1:30 o en segundos (90)")
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("shuffle")
    .setDescription("Activa o desactiva el modo aleatorio 🔀"),

  new SlashCommandBuilder()
    .setName("loopplaylist")
    .setDescription("Activa o desactiva el loop infinito 🔁"),

].map((cmd) => cmd.toJSON());

const commands = [
  ...musicCommands,
  ...socialCommandDefinitions,
  helpCommandDefinition,
  panelCommandDefinition,
  clipCommandDefinition,
];

const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN!);

async function deployCommands() {
  try {
    const forceGlobal =
      process.argv.includes("--global") ||
      ["1", "true", "yes"].includes(
        String(process.env.DEPLOY_GLOBAL ?? "").trim().toLowerCase()
      );

    const guildId = forceGlobal ? "" : process.env.GUILD_ID?.trim();
    const route   = guildId
      ? Routes.applicationGuildCommands(process.env.CLIENT_ID!, guildId)
      : Routes.applicationCommands(process.env.CLIENT_ID!);

    console.log(
      guildId
        ? `🔄 Registrando comandos slash en el guild ${guildId} (instantáneo)...`
        : "🔄 Registrando comandos slash globales (puede tardar hasta 1 hora)..."
    );

    // Discord no permite que una actualización masiva de comandos globales
    // elimine el comando Entry Point de la Activity (type 4). Hay que
    // reenviarlo tal cual dentro del propio PUT.
    let body: unknown[] = commands;

    if (!guildId) {
      const existing = (await rest.get(route)) as Array<{ type?: number }>;
      const entryPoints = existing.filter((cmd) => cmd.type === 4);

      if (entryPoints.length > 0) {
        body = [...entryPoints, ...commands];
        console.log(
          `   (conservando ${entryPoints.length} comando(s) Entry Point de la Activity)`
        );
      } else {
        console.warn(
          "   ⚠️ No se encontró el comando Entry Point; si la Activity está activada, Discord puede rechazar la actualización."
        );
      }
    }

    await rest.put(route, { body });

    console.log(
      "✅ Comandos registrados:\n" +
      commands.map((c) => `   /${c.name} — ${c.description}`).join("\n")
    );
  } catch (error) {
    console.error("❌ Error registrando comandos:", error);
  }
}

deployCommands();