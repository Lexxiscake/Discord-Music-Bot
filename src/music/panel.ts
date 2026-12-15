import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
} from "discord.js";
import { Shoukaku } from "shoukaku";
import {
  buildProgressBar,
  formatDuration,
  getNowPlaying,
  getQueue,
  pauseSong,
  resumeSong,
  skipSong,
  stopSong,
  toggleLoop,
  toggleShuffle,
} from "./player";

const PANEL_PREFIX = "music:panel:";

export function isMusicPanelButton(interaction: ButtonInteraction): boolean {
  return interaction.customId.startsWith(PANEL_PREFIX);
}

export function buildPanelReply(guildId: string) {
  const info = getNowPlaying(guildId);
  const embed = new EmbedBuilder()
    .setColor(info ? 0x5865f2 : 0x95a5a6)
    .setTitle("🎛️ Panel de música")
    .setFooter({ text: "Aiko • música" })
    .setTimestamp();

  if (!info) {
    embed.setDescription(
      [
        "Ahora mismo no hay nada reproduciéndose.",
        "",
        "Usa `/play <canción o URL>` para empezar.",
      ].join("\n")
    );
  } else {
    const bar =
      info.duration > 0
        ? buildProgressBar(info.position, info.duration)
        : "─────────────────";
    const titleLine = info.uri ? `**[${info.title}](${info.uri})**` : `**${info.title}**`;

    embed
      .setDescription(
        [
          `${info.paused ? "⏸" : "▶️"} ${titleLine}`,
          `👤 ${info.author}`,
          "",
          `\`${bar}\``,
          `\`${formatDuration(info.position)} / ${formatDuration(info.duration)}\``,
        ].join("\n")
      )
      .addFields(
        { name: "En cola", value: `**${info.remaining}**`, inline: true },
        { name: "Shuffle", value: info.shuffle ? "🔀 ON" : "➡️ OFF", inline: true },
        { name: "Loop", value: info.loop ? "🔁 ON" : "➡️ OFF", inline: true }
      );
  }

  const disabled = !info;
  const toggle = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}toggle`)
    .setLabel(info?.paused ? "▶️ Reanudar" : "⏸ Pausar")
    .setStyle(info?.paused ? ButtonStyle.Success : ButtonStyle.Secondary)
    .setDisabled(disabled);
  const skip = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}skip`)
    .setLabel("⏭ Saltar")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
  const stop = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}stop`)
    .setLabel("⏹ Detener")
    .setStyle(ButtonStyle.Danger)
    .setDisabled(disabled);
  const shuffle = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}shuffle`)
    .setLabel("🔀 Shuffle")
    .setStyle(info?.shuffle ? ButtonStyle.Success : ButtonStyle.Secondary)
    .setDisabled(disabled);
  const loop = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}loop`)
    .setLabel("🔁 Loop")
    .setStyle(info?.loop ? ButtonStyle.Success : ButtonStyle.Secondary)
    .setDisabled(disabled);
  const refresh = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}refresh`)
    .setLabel("🔄 Actualizar")
    .setStyle(ButtonStyle.Primary);
  const queue = new ButtonBuilder()
    .setCustomId(`${PANEL_PREFIX}queue`)
    .setLabel("📋 Ver cola")
    .setStyle(ButtonStyle.Secondary);

  const rows = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(toggle, skip, stop, shuffle, loop),
    new ActionRowBuilder<ButtonBuilder>().addComponents(refresh, queue),
  ];

  return { embeds: [embed], components: rows };
}

export async function handlePanelCommand(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  await interaction.reply(buildPanelReply(interaction.guildId!));
}

export async function handleMusicPanelInteraction(
  interaction: ButtonInteraction,
  lavalink: Shoukaku | undefined
): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) return;

  const action = interaction.customId.slice(PANEL_PREFIX.length);

  if (action === "queue") {
    await interaction.reply({ content: getQueue(guildId), ephemeral: true });
    return;
  }

  if (!lavalink && action === "stop") {
    await interaction.reply({
      content: "⏳ La música todavía se está iniciando. Intenta de nuevo en unos segundos.",
      ephemeral: true,
    });
    return;
  }

  switch (action) {
    case "toggle": {
      const info = getNowPlaying(guildId);
      if (info) {
        if (info.paused) await resumeSong(guildId);
        else await pauseSong(guildId);
      }
      break;
    }
    case "skip":
      await skipSong(guildId);
      break;
    case "stop":
      await stopSong(guildId, lavalink);
      break;
    case "shuffle":
      toggleShuffle(guildId);
      break;
    case "loop":
      toggleLoop(guildId);
      break;
    case "refresh":
    default:
      break;
  }

  await interaction.update(buildPanelReply(guildId));
}
