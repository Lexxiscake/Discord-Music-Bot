import {
  Client,
  GatewayIntentBits,
  Interaction,
  TextChannel,
  VoiceState,
} from "discord.js";

import dotenv from "dotenv";
dotenv.config();

import { createLavalinkClient } from "./lavalink/client";
import { startActivityServer } from "./activity/server";
import {
  playSong,
  skipSong,
  stopSong,
  getQueue,
  toggleShuffle,
  toggleLoop,
  pauseSong,
  resumeSong,
  seekSong,
  getNowPlaying,
  formatDuration,
  buildProgressBar,
  onVoiceChannelEmpty,
  onVoiceChannelJoined,
} from "./music/player";
import { queues } from "./music/queue";
import { Shoukaku } from "shoukaku";
import { handleSocialCommand, isSocialCommand } from "./social/commands";
import { handleSocialComponent } from "./social/components";
import { startBirthdayScheduler } from "./social/birthdays";
import { handleHelpCommand, handleHelpComponent, isHelpComponent } from "./help/help";
import {
  handleMusicPanelInteraction,
  handlePanelCommand,
  isMusicPanelButton,
} from "./music/panel";
import { handleClipCommand } from "./music/clip";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

let lavalink: Shoukaku;

async function start() {
  if (!process.env.DISCORD_TOKEN) {
    throw new Error("Falta DISCORD_TOKEN en el archivo .env");
  }

  console.log("🚀 Iniciando bot...");

  // Actividad de Discord (GIF de la ardilla). Corre en este mismo proceso;
  // si el puerto falla, solo se registra el error y la música sigue igual.
  startActivityServer();

  await client.login(process.env.DISCORD_TOKEN);
  console.log(`✅ Logeado como ${client.user?.tag}`);
  lavalink = createLavalinkClient(client);
  console.log("🧩 Shoukaku creado");

  // Anuncia cumpleaños cada hora (y una vez al arrancar) sin bloquear el login.
  startBirthdayScheduler(client);
}

start().catch((err) => {
  console.error("❌ No se pudo iniciar el bot:", err);
  process.exit(1);
});

process.on("unhandledRejection", (err) => {
  console.error("[UnhandledRejection]", err);
});

client.on("error", (err) => {
  console.error("[Discord Client Error]", err);
});

// ─────────────────────────────────────────────
// AUTO-DISCONNECT — detecta canal vacío
// ─────────────────────────────────────────────

client.on("voiceStateUpdate", (oldState: VoiceState, newState: VoiceState) => {
  if (!lavalink) return;

  const guildId = oldState.guild.id;
  const queue   = queues.get(guildId);
  if (!queue) return;

  // ID del canal donde está el bot
  const botChannelId = oldState.guild.members.me?.voice.channelId;
  if (!botChannelId) return;

  // El bot se movió o desconectó — ignorar
  if (oldState.member?.id === client.user?.id) return;

  const channel = oldState.guild.channels.cache.get(botChannelId);
  if (!channel?.isVoiceBased()) return;

  // Contar miembros humanos en el canal (excluir bots)
  const humans = channel.members.filter((m) => !m.user.bot).size;

  if (humans === 0) {
    // Canal quedó vacío → pausar y programar desconexión
    onVoiceChannelEmpty(guildId, lavalink);
  } else if (newState.channelId === botChannelId) {
    // Alguien se unió al canal del bot → cancelar timer y reanudar
    onVoiceChannelJoined(guildId);
  }
});

// ─────────────────────────────────────────────
// SLASH COMMANDS
// ─────────────────────────────────────────────

client.on("interactionCreate", async (interaction: Interaction) => {
  // Botones, selects y modals (ayuda, panel de música y sociales).
  if (
    interaction.isButton() ||
    interaction.isModalSubmit() ||
    interaction.isStringSelectMenu()
  ) {
    try {
      if (isHelpComponent(interaction)) {
        await handleHelpComponent(interaction);
      } else if (interaction.isButton() && isMusicPanelButton(interaction)) {
        await handleMusicPanelInteraction(interaction, lavalink);
      } else if (interaction.isButton() || interaction.isModalSubmit()) {
        await handleSocialComponent(interaction);
      }
    } catch (err) {
      console.error("[Component Error]", err);
      if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
        await interaction
          .reply({ content: "❌ Ocurrió un error con esta interacción.", ephemeral: true })
          .catch(() => null);
      }
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName } = interaction;

  try {
    if (!interaction.inGuild() || !interaction.guildId) {
      await interaction.reply({
        content: "❌ Este bot solo funciona dentro de un servidor.",
        ephemeral: true,
      });
      return;
    }

    // Comandos que no dependen de Lavalink.
    if (commandName === "ayuda") {
      await handleHelpCommand(interaction);
      return;
    }

    if (commandName === "clip") {
      await handleClipCommand(interaction);
      return;
    }

    if (commandName === "panel") {
      await handlePanelCommand(interaction);
      return;
    }

    if (isSocialCommand(commandName)) {
      await handleSocialCommand(interaction);
      return;
    }

    if (!lavalink) {
      await interaction.reply({
        content: "⏳ El bot todavía se está iniciando. Intenta de nuevo en unos segundos.",
        ephemeral: true,
      });
      return;
    }

    switch (commandName) {

      case "ping": {
        await interaction.reply("🏓 Pong!");
        break;
      }

      case "play": {
        const member = await interaction.guild?.members
          .fetch(interaction.user.id)
          .catch(() => null);
        const voiceChannel = member?.voice.channel;

        if (!voiceChannel) {
          await interaction.reply({ content: "❌ Debes estar en un canal de voz.", ephemeral: true });
          return;
        }

        const query = interaction.options.get("query")?.value as string;
        if (!query) {
          await interaction.reply({ content: "❌ Debes indicar una canción o URL.", ephemeral: true });
          return;
        }

        const textChannel = interaction.channel;
        if (!textChannel || !textChannel.isTextBased() || !textChannel.isSendable()) {
          await interaction.reply({
            content: "❌ Necesito un canal de texto donde poder responder.",
            ephemeral: true,
          });
          return;
        }

        await interaction.deferReply();
        await interaction.editReply(`🔎 Buscando: \`${query}\``);

        const result = await playSong(
          lavalink,
          interaction.guildId,
          voiceChannel,
          textChannel as TextChannel,
          query
        );

        await interaction.editReply(result);
        break;
      }

      case "skip": {
        const result = await skipSong(interaction.guildId);

        if (result === "skipped") {
          await interaction.reply("⏭ Canción saltada.");
        } else {
          await interaction.reply({ content: "❌ No hay nada reproduciéndose.", ephemeral: true });
        }
        break;
      }

      case "stop": {
        await stopSong(interaction.guildId, lavalink);
        await interaction.reply("⏹ Música detenida y cola limpiada.");
        break;
      }

      case "queue": {
        await interaction.reply(getQueue(interaction.guildId));
        break;
      }

      case "pause": {
        const result = await pauseSong(interaction.guildId);
        if (result === "paused") {
          await interaction.reply("⏸ Música pausada. Usa `/resume` para continuar.");
        } else {
          await interaction.reply({ content: "❌ No hay nada reproduciéndose o ya está pausado.", ephemeral: true });
        }
        break;
      }

      case "resume": {
        const result = await resumeSong(interaction.guildId);
        if (result === "resumed") {
          await interaction.reply("▶️ Reproducción reanudada.");
        } else {
          await interaction.reply({ content: "❌ La música no está pausada.", ephemeral: true });
        }
        break;
      }

      case "seek": {
        const input = interaction.options.get("position")?.value as string;
        let totalSeconds = 0;
        const parts = input.trim().split(":").map(Number);

        if (parts.some(isNaN)) {
          await interaction.reply({ content: "❌ Formato inválido. Usa `1:30` o `90` (segundos).", ephemeral: true });
          break;
        }

        if (parts.length === 1)      totalSeconds = parts[0];
        else if (parts.length === 2) totalSeconds = parts[0] * 60 + parts[1];
        else if (parts.length === 3) totalSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];

        const posMs  = totalSeconds * 1000;
        const result = await seekSong(interaction.guildId, posMs);

        switch (result) {
          case "ok":           await interaction.reply(`⏩ Saltando a \`${formatDuration(posMs)}\`.`); break;
          case "not_playing":  await interaction.reply({ content: "❌ No hay nada reproduciéndose.", ephemeral: true }); break;
          case "out_of_range": await interaction.reply({ content: "❌ Posición fuera del rango de la canción.", ephemeral: true }); break;
          case "not_seekable": await interaction.reply({ content: "❌ No se puede buscar en streams en vivo.", ephemeral: true }); break;
        }
        break;
      }

      case "nowplaying": {
        const info = getNowPlaying(interaction.guildId);

        if (!info) {
          await interaction.reply({ content: "❌ No hay nada reproduciéndose.", ephemeral: true });
          break;
        }

        const posStr     = formatDuration(info.position);
        const durStr     = formatDuration(info.duration);
        const bar        = info.duration > 0 ? buildProgressBar(info.position, info.duration) : "─────────────────";
        const statusIcon = info.paused ? "⏸" : "▶️";
        const titleLine  = info.uri ? `**[${info.title}](${info.uri})**` : `**${info.title}**`;

        await interaction.reply([
          `${statusIcon} ${titleLine}`,
          `👤 ${info.author}`,
          ``,
          `\`${bar}\``,
          `\`${posStr} / ${durStr}\``,
          ``,
          `${info.shuffle ? "🔀 ON" : "🔀 OFF"}  ${info.loop ? "🔁 ON" : "🔁 OFF"}  📋 ${info.remaining} en cola`,
        ].join("\n"));
        break;
      }

      case "shuffle": {
        const guildId = interaction.guildId;
        const queue   = queues.get(guildId);
        const enabled = toggleShuffle(guildId);

        if (!queue) {
          await interaction.reply(
            enabled
              ? "🔀 Shuffle activado. Se aplicará cuando uses `/play`."
              : "➡️ Shuffle desactivado."
          );
          break;
        }

        if (enabled && queue.tracks.length > 1) {
          const arr = queue.tracks;
          for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [arr[i], arr[j]] = [arr[j], arr[i]];
          }
          await interaction.reply(`🔀 Shuffle activado — cola reorganizada (${arr.length} canciones).`);
        } else {
          await interaction.reply(enabled ? "🔀 Shuffle activado." : "➡️ Shuffle desactivado.");
        }
        break;
      }

      case "loopplaylist": {
        const enabled = toggleLoop(interaction.guildId);
        await interaction.reply(enabled ? "🔁 Loop infinito activado." : "⏹ Loop infinito desactivado.");
        break;
      }

    }
  } catch (err) {
    console.error("[Command Error]", err);

    if (!interaction.isRepliable()) return;

    const content = "❌ Ocurrió un error ejecutando el comando.";

    try {
      if (interaction.deferred && !interaction.replied) {
        await interaction.editReply({ content });
      } else if (interaction.replied) {
        await interaction.followUp({ content, ephemeral: true });
      } else {
        await interaction.reply({ content, ephemeral: true });
      }
    } catch (replyErr) {
      console.error("[Command Error] No se pudo responder:", replyErr);
    }
  }
});
