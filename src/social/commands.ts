import {
  ActionRowBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { randomBytes } from "crypto";
import {
  DARES,
  EIGHT_BALL_RESPONSES,
  INTERACTION_MAP,
  TRUTHS,
  WYR_QUESTIONS,
  pick,
} from "./content";
import { parseRoll } from "./dice";
import { getReactionGif } from "./gifs";
import { buildShipEmbed, shipPercent } from "./ship";
import { pruneWyrPolls, wyrPolls } from "./state";
import {
  getBirthdays,
  getConfessionChannel,
  getGuildInteractions,
  getGuildTotals,
  getInteractionCounts,
  getStats,
  recordInteraction,
  recordSoloInteraction,
  removeBirthday,
  setBirthday,
  setBirthdayChannel,
  setConfessionChannel,
} from "./store";
import {
  buildCoinflipEmbed,
  buildCoinflipRow,
  buildInteractEmbed,
  buildInteractReturnRow,
  buildRollEmbed,
  buildRollRow,
  buildShipRow,
  buildTodEmbed,
  buildTodRow,
  buildWyrEmbed,
  buildWyrRow,
} from "./views";

export const SOCIAL_COMMAND_NAMES = [
  "interact",
  "ship",
  "8ball",
  "choose",
  "coinflip",
  "roll",
  "dados",
  "wouldyourather",
  "truthordare",
  "confesion",
  "cumple",
  "abrazos",
] as const;

const SOCIAL_COMMAND_SET = new Set<string>(SOCIAL_COMMAND_NAMES);
const COOLDOWN_COMMANDS = new Set([
  "interact",
  "ship",
  "8ball",
  "choose",
  "coinflip",
  "roll",
  "dados",
  "wouldyourather",
  "truthordare",
]);
const COOLDOWN_MS = 1500;
const cooldowns = new Map<string, number>();

export function isSocialCommand(name: string): boolean {
  return SOCIAL_COMMAND_SET.has(name);
}

function checkCooldown(interaction: ChatInputCommandInteraction): boolean {
  const key = `${interaction.user.id}:${interaction.commandName}`;
  const now = Date.now();
  const last = cooldowns.get(key) ?? 0;
  if (now - last < COOLDOWN_MS) return false;
  cooldowns.set(key, now);
  return true;
}

export async function handleSocialCommand(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  if (!isSocialCommand(interaction.commandName)) return;

  if (COOLDOWN_COMMANDS.has(interaction.commandName) && !checkCooldown(interaction)) {
    await interaction.reply({
      content: "⏳ Espera un momento antes de volver a usar este comando.",
      ephemeral: true,
    });
    return;
  }

  switch (interaction.commandName) {
    case "interact":
      return handleInteract(interaction);
    case "ship":
      return handleShip(interaction);
    case "8ball":
      return handleEightBall(interaction);
    case "choose":
      return handleChoose(interaction);
    case "coinflip":
      return handleCoinflip(interaction);
    case "roll":
      return handleRoll(interaction);
    case "dados":
      return handleDados(interaction);
    case "wouldyourather":
      return handleWouldYouRather(interaction);
    case "truthordare":
      return handleTruthOrDare(interaction);
    case "confesion":
      return handleConfesion(interaction);
    case "cumple":
      return handleCumple(interaction);
    case "abrazos":
      return handleAbrazos(interaction);
    default:
      return;
  }
}

async function handleInteract(interaction: ChatInputCommandInteraction): Promise<void> {
  const actionKey = interaction.options.getString("accion", true);
  const action = INTERACTION_MAP[actionKey];
  if (!action) {
    await interaction.reply({ content: "❌ Esa interacción no existe.", ephemeral: true });
    return;
  }

  const target = interaction.options.getUser("usuario");
  if (!action.solo && !target) {
    await interaction.reply({
      content: `❌ Para **${action.label.toLowerCase()}** necesitas mencionar a alguien.`,
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply();
  const gif = await getReactionGif(action.gif);
  const guildId = interaction.guildId!;

  let counts;
  let components: ActionRowBuilder<any>[] = [];

  if (target) {
    counts = target.bot
      ? getInteractionCounts(guildId, interaction.user.id, target.id, action.key)
      : recordInteraction(guildId, interaction.user.id, target.id, action.key);
    components = [buildInteractReturnRow(action.key, interaction.user.id, target.id)];
  } else {
    counts = recordSoloInteraction(guildId, interaction.user.id, action.key);
  }

  const embed = buildInteractEmbed(interaction.user, target, action, gif, counts);

  await interaction.editReply({ embeds: [embed], components });
}

async function handleShip(interaction: ChatInputCommandInteraction): Promise<void> {
  const user1 = interaction.options.getUser("usuario1", true);
  const user2 = interaction.options.getUser("usuario2") ?? interaction.user;
  const percent = shipPercent(user1.id, user2.id, Date.now().toString());
  const embed = buildShipEmbed(user1, user2, percent, interaction.user);

  await interaction.reply({
    embeds: [embed],
    components: [buildShipRow(user1.id, user2.id, interaction.user.id)],
  });
}

async function handleEightBall(interaction: ChatInputCommandInteraction): Promise<void> {
  const question = interaction.options.getString("pregunta", true);
  const answer = pick(EIGHT_BALL_RESPONSES);

  const embed = new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle("🎱 La bola mágica dice...")
    .setDescription(`**${question}**\n\n${answer}`)
    .setFooter({ text: `Preguntado por ${interaction.user.displayName}` })
    .setTimestamp();

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleChoose(interaction: ChatInputCommandInteraction): Promise<void> {
  const raw = interaction.options.getString("opciones", true);
  const options = raw
    .split(/[|\n]/)
    .map((option) => option.trim())
    .filter(Boolean);

  if (options.length < 2) {
    await interaction.reply({
      content: "❌ Dame al menos dos opciones separadas con `|`. Ejemplo: `pizza | sushi | tacos`.",
      ephemeral: true,
    });
    return;
  }

  if (options.length > 20) {
    await interaction.reply({
      content: "❌ Como máximo puedo elegir entre 20 opciones.",
      ephemeral: true,
    });
    return;
  }

  const chosen = pick(options);
  const embed = new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle("🎯 Elegí por ti")
    .setDescription(`**${chosen}**`)
    .addFields({
      name: "Opciones",
      value: options.map((option) => `• ${option}`).join("\n").slice(0, 1024),
    })
    .setFooter({ text: `Elegido entre ${options.length} opciones` })
    .setTimestamp();

  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handleCoinflip(interaction: ChatInputCommandInteraction): Promise<void> {
  const result = Math.random() < 0.5 ? "Cara" : "Cruz";
  await interaction.reply({
    embeds: [buildCoinflipEmbed(result, interaction.user)],
    components: [buildCoinflipRow(interaction.user.id)],
  });
}

async function handleRoll(interaction: ChatInputCommandInteraction): Promise<void> {
  const input = interaction.options.getString("dados") ?? "1d100";
  await replyWithRoll(interaction, input);
}

async function handleDados(interaction: ChatInputCommandInteraction): Promise<void> {
  const count = interaction.options.getInteger("cantidad") ?? 1;
  const sides = interaction.options.getInteger("caras") ?? 100;
  await replyWithRoll(interaction, `${count}d${sides}`);
}

async function replyWithRoll(
  interaction: ChatInputCommandInteraction,
  input: string
): Promise<void> {
  const result = parseRoll(input);
  if (!result) {
    await interaction.reply({
      content:
        "❌ Formato inválido. Usa algo como `1d100`, `2d20+3` o `4d6-1` (1-20 dados, 2-1000 caras).",
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({
    embeds: [buildRollEmbed(result, interaction.user)],
    components: [buildRollRow(result.notation, interaction.user.id)],
  });
}

async function handleWouldYouRather(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  pruneWyrPolls();
  const pollId = randomBytes(4).toString("hex");
  const poll = {
    question: pick(WYR_QUESTIONS),
    a: new Set<string>(),
    b: new Set<string>(),
    createdAt: Date.now(),
  };
  wyrPolls.set(pollId, poll);

  await interaction.reply({
    embeds: [buildWyrEmbed(poll)],
    components: [buildWyrRow(pollId)],
  });
}

async function handleTruthOrDare(interaction: ChatInputCommandInteraction): Promise<void> {
  const tipo = interaction.options.getString("tipo");

  if (tipo) {
    const isDare = tipo === "reto";
    const prompt = isDare ? pick(DARES) : pick(TRUTHS);
    await interaction.reply({
      content: `**${isDare ? "Reto" : "Verdad"}:** ${prompt}`,
      components: [buildTodRow(true)],
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({
    embeds: [buildTodEmbed()],
    components: [buildTodRow(false)],
  });
}

async function handleConfesion(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId!;
  const sub = interaction.options.getSubcommand();

  if (sub === "canal") {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({
        content: "❌ Necesitas el permiso **Gestionar servidor** para configurar el canal.",
        ephemeral: true,
      });
      return;
    }

    const option = interaction.options.getChannel("canal", true);
    const channel = interaction.guild?.channels.resolve(option.id) ?? null;
    if (!channel || !channel.isTextBased() || !channel.isSendable()) {
      await interaction.reply({
        content: "❌ Necesito un canal de texto donde pueda escribir.",
        ephemeral: true,
      });
      return;
    }

    setConfessionChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Las confesiones se publicarán en <#${channel.id}>.`,
      ephemeral: true,
    });
    return;
  }

  if (sub === "config") {
    const channelId = getConfessionChannel(guildId);
    if (!channelId) {
      await interaction.reply({
        content: "📝 Todavía no hay un canal de confesiones. Un admin puede usar `/confesion canal`.",
        ephemeral: true,
      });
      return;
    }
    await interaction.reply({
      content: `📝 Las confesiones se publican en <#${channelId}>.`,
      ephemeral: true,
    });
    return;
  }

  const channelId = getConfessionChannel(guildId);
  if (!channelId) {
    await interaction.reply({
      content: "📝 Un admin debe configurar el canal con `/confesion canal` antes de enviar confesiones.",
      ephemeral: true,
    });
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId("social:confesion:modal")
    .setTitle("Confesión anónima")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("texto")
          .setLabel("Tu confesión")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setMinLength(1)
          .setRequired(true)
          .setPlaceholder("Nadie sabrá que fuiste tú...")
      )
    );

  await interaction.showModal(modal);
}

async function handleCumple(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId!;
  const sub = interaction.options.getSubcommand();

  if (sub === "set") {
    const day = interaction.options.getInteger("dia", true);
    const month = interaction.options.getInteger("mes", true);

    if (!isValidDay(day, month)) {
      await interaction.reply({
        content: "❌ Esa fecha no existe. Revisa el día y el mes.",
        ephemeral: true,
      });
      return;
    }

    setBirthday(guildId, interaction.user.id, day, month);
    const embed = new EmbedBuilder()
      .setColor(0xff7eb6)
      .setTitle("🎂 Cumpleaños guardado")
      .setDescription(
        `Tu cumpleaños es el **${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}**.\nTe avisaré ese día en el canal configurado.`
      )
      .setFooter({ text: "Aiko • cumpleaños" })
      .setTimestamp();

    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === "borrar") {
    const removed = removeBirthday(guildId, interaction.user.id);
    await interaction.reply({
      content: removed
        ? "🗑️ Tu cumpleaños se borró correctamente."
        : "❌ No tenías un cumpleaños guardado.",
      ephemeral: true,
    });
    return;
  }

  if (sub === "canal") {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({
        content: "❌ Necesitas el permiso **Gestionar servidor** para configurar el canal.",
        ephemeral: true,
      });
      return;
    }

    const option = interaction.options.getChannel("canal", true);
    const channel = interaction.guild?.channels.resolve(option.id) ?? null;
    if (!channel || !channel.isTextBased() || !channel.isSendable()) {
      await interaction.reply({
        content: "❌ Necesito un canal de texto donde pueda escribir.",
        ephemeral: true,
      });
      return;
    }

    setBirthdayChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Anunciaré los cumpleaños en <#${channel.id}>.`,
      ephemeral: true,
    });
    return;
  }

  const birthdays = getBirthdays(guildId).sort(
    (a, b) => a.month - b.month || a.day - b.day
  );

  if (birthdays.length === 0) {
    await interaction.reply({
      content: "🎂 Todavía no hay cumpleaños registrados. Usa `/cumple set`.",
      ephemeral: true,
    });
    return;
  }

  const lines = birthdays
    .slice(0, 30)
    .map(
      (birthday) =>
        `🎂 <@${birthday.userId}> — ${String(birthday.day).padStart(2, "0")}/${String(
          birthday.month
        ).padStart(2, "0")}`
    );

  const embed = new EmbedBuilder()
    .setColor(0xff7eb6)
    .setTitle("🎂 Cumpleaños del servidor")
    .setDescription(lines.join("\n"))
    .setFooter({
      text: `${birthdays.length} cumpleaños registrados${birthdays.length > 30 ? " (mostrando 30)" : ""}`,
    });

  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleAbrazos(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId!;
  const target = interaction.options.getUser("usuario");
  const actionKeyRaw = interaction.options.getString("accion");
  const actionKey = actionKeyRaw && INTERACTION_MAP[actionKeyRaw] ? actionKeyRaw : null;
  const action = actionKey ? INTERACTION_MAP[actionKey] : null;
  const tipo = interaction.options.getString("tipo") ?? "received";
  const totals = getGuildTotals(guildId);

  if (target) {
    const stats = getStats(guildId, target.id);
    const received = actionKey ? stats.received[actionKey] ?? 0 : sum(stats.received);
    const given = actionKey ? stats.given[actionKey] ?? 0 : sum(stats.given);
    const serverTotal = actionKey ? totals[actionKey] ?? 0 : sum(totals);
    const pairCount = actionKey
      ? getInteractionCounts(guildId, interaction.user.id, target.id, actionKey).pair
      : 0;

    const breakdown = Object.entries(stats.received)
      .map(([key, count]) => ({ action: INTERACTION_MAP[key], count }))
      .filter((entry) => entry.action && entry.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 12)
      .map((entry) => `${entry.action.emoji} ${entry.action.label}: **${entry.count}**`)
      .join("\n");

    const embed = new EmbedBuilder()
      .setColor(0xff8fb1)
      .setTitle(
        action
          ? `${action.emoji} ${action.label} de ${target.displayName}`
          : `🤗 Interacciones de ${target.displayName}`
      )
      .setThumbnail(target.displayAvatarURL({ size: 128 }))
      .addFields(
        { name: "Recibidas", value: `**${received}**`, inline: true },
        { name: "Dadas", value: `**${given}**`, inline: true }
      );

    if (!action && breakdown) {
      embed.addFields({ name: "Desglose", value: breakdown });
    }

    if (action) {
      embed.addFields(
        { name: "En el servidor", value: `**${serverTotal}**`, inline: true },
        { name: "Entre ustedes", value: `**${pairCount}**`, inline: true }
      );
    }

    embed
      .setFooter({ text: "Aiko • interacciones" })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
    return;
  }

  const all = getGuildInteractions(guildId);
  const rows = Object.entries(all)
    .map(([userId, stats]) => ({
      userId,
      count: actionKey
        ? tipo === "given"
          ? stats.given[actionKey] ?? 0
          : stats.received[actionKey] ?? 0
        : tipo === "given"
          ? sum(stats.given)
          : sum(stats.received),
    }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  if (rows.length === 0) {
    await interaction.reply({
      content: "🤗 Todavía no hay interacciones guardadas. Usa `/interact` para empezar.",
      ephemeral: true,
    });
    return;
  }

  const medals = ["🥇", "🥈", "🥉"];
  const lines = rows.map(
    (row, index) => `${medals[index] ?? `**${index + 1}.**`} <@${row.userId}> — **${row.count}**`
  );

  const title = action
    ? `${action.emoji} Ranking de ${action.label}`
    : tipo === "given"
      ? "🤗 Interacciones dadas"
      : "🤗 Interacciones recibidas";

  const embed = new EmbedBuilder()
    .setColor(0xff8fb1)
    .setTitle(title)
    .setDescription(lines.join("\n"))
    .setFooter({
      text: actionKey
        ? `📊 ${totals[actionKey] ?? 0} ${action.label.toLowerCase()} en total`
        : `📊 ${sum(totals)} interacciones en total`,
    })
    .setTimestamp();

  if (!actionKey) {
    const totalLines = Object.entries(totals)
      .map(([key, count]) => ({ action: INTERACTION_MAP[key], count }))
      .filter((entry) => entry.action && entry.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map((entry) => `${entry.action.emoji} ${entry.action.label}: **${entry.count}**`)
      .join("\n");

    if (totalLines) {
      embed.addFields({ name: "📊 Totales por interacción", value: totalLines });
    }
  }

  await interaction.reply({ embeds: [embed] });
}

function isValidDay(day: number, month: number): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const date = new Date(2000, month - 1, day);
  return (
    date.getFullYear() === 2000 &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

function sum(values: Record<string, number>): number {
  return Object.values(values).reduce((total, value) => total + (Number(value) || 0), 0);
}
