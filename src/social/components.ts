import {
  ButtonInteraction,
  EmbedBuilder,
  ModalSubmitInteraction,
} from "discord.js";
import { CONFESSION_COLORS, DARES, INTERACTION_MAP, TRUTHS, pick } from "./content";
import { parseRoll } from "./dice";
import { getReactionGif } from "./gifs";
import { buildShipEmbed, shipPercent } from "./ship";
import { wyrPolls } from "./state";
import { getConfessionChannel, getInteractionCounts, recordInteraction } from "./store";
import {
  buildCoinflipEmbed,
  buildCoinflipRow,
  buildInteractEmbed,
  buildInteractReturnRow,
  buildRollEmbed,
  buildRollRow,
  buildShipRow,
  buildTodRow,
  buildWyrEmbed,
} from "./views";

export async function handleSocialComponent(
  interaction: ButtonInteraction | ModalSubmitInteraction
): Promise<void> {
  if (interaction.isModalSubmit()) {
    if (interaction.customId === "social:confesion:modal") {
      await handleConfesionModal(interaction);
    }
    return;
  }

  if (!interaction.isButton()) return;
  const parts = interaction.customId.split(":");
  if (parts[0] !== "social") return;

  switch (parts[1]) {
    case "interact":
      return handleInteractReturn(interaction, parts);
    case "ship":
      return handleShipReroll(interaction, parts);
    case "wyr":
      return handleWyrVote(interaction, parts);
    case "tod":
      return handleTodButton(interaction, parts);
    case "coinflip":
      return handleCoinflipAgain(interaction, parts);
    case "roll":
      return handleRollAgain(interaction, parts);
    default:
      return;
  }
}

async function handleInteractReturn(
  interaction: ButtonInteraction,
  parts: string[]
): Promise<void> {
  if (parts[2] !== "return") return;

  const actionKey = parts[3];
  const authorId = parts[4];
  const targetId = parts[5];
  const action = INTERACTION_MAP[actionKey];

  if (!action || !authorId || !targetId) {
    await interaction.reply({
      content: "❌ Esta interacción ya no es válida.",
      ephemeral: true,
    });
    return;
  }

  if (interaction.user.id !== targetId) {
    await interaction.reply({
      content: "❌ Solo la persona que recibió la interacción puede devolverla.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply();
  const author = await interaction.client.users.fetch(authorId).catch(() => null);
  const gif = await getReactionGif(action.gif);

  const counts = interaction.guildId
    ? author && !author.bot
      ? recordInteraction(interaction.guildId, interaction.user.id, authorId, action.key)
      : getInteractionCounts(interaction.guildId, interaction.user.id, authorId, action.key)
    : undefined;

  const embed = buildInteractEmbed(interaction.user, author, action, gif, counts);

  const row = author
    ? buildInteractReturnRow(action.key, interaction.user.id, author.id)
    : null;

  await interaction.editReply({
    embeds: [embed],
    ...(row ? { components: [row] } : {}),
  });
}

async function handleShipReroll(
  interaction: ButtonInteraction,
  parts: string[]
): Promise<void> {
  const user1Id = parts[2];
  const user2Id = parts[3];
  const requesterId = parts[4];

  if (!user1Id || !user2Id || !requesterId) {
    await replyOldButton(interaction, "ship");
    return;
  }

  if (interaction.user.id !== requesterId) {
    await replyNotAuthor(interaction, "ship");
    return;
  }

  const user1 = await interaction.client.users.fetch(user1Id).catch(() => null);
  const user2 = await interaction.client.users.fetch(user2Id).catch(() => null);

  if (!user1 || !user2) {
    await interaction.reply({
      content: "❌ No pude encontrar a una de las personas del ship.",
      ephemeral: true,
    });
    return;
  }

  const percent = shipPercent(user1.id, user2.id, Date.now().toString());
  const embed = buildShipEmbed(user1, user2, percent, interaction.user);

  await interaction.update({
    embeds: [embed],
    components: [buildShipRow(user1.id, user2.id, requesterId)],
  });
}

async function handleWyrVote(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const option = parts[2];
  const pollId = parts[3];
  const poll = wyrPolls.get(pollId);

  if (!poll) {
    await interaction.reply({
      content: "❌ Esta encuesta ya expiró. Crea otra con `/wouldyourather`.",
      ephemeral: true,
    });
    return;
  }

  const userId = interaction.user.id;
  if (option === "a") {
    if (poll.a.has(userId)) poll.a.delete(userId);
    else {
      poll.a.add(userId);
      poll.b.delete(userId);
    }
  } else if (option === "b") {
    if (poll.b.has(userId)) poll.b.delete(userId);
    else {
      poll.b.add(userId);
      poll.a.delete(userId);
    }
  }

  await interaction.update({ embeds: [buildWyrEmbed(poll)] });
}

async function handleTodButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const isDare = parts[2] === "reto";
  const prompt = isDare ? pick(DARES) : pick(TRUTHS);

  await interaction.reply({
    content: `**${isDare ? "Reto" : "Verdad"}:** ${prompt}`,
    components: [buildTodRow(true)],
    ephemeral: true,
  });
}

async function handleCoinflipAgain(
  interaction: ButtonInteraction,
  parts: string[]
): Promise<void> {
  const authorId = parts[2];

  if (!authorId) {
    await replyOldButton(interaction, "coinflip");
    return;
  }

  if (interaction.user.id !== authorId) {
    await replyNotAuthor(interaction, "coinflip");
    return;
  }

  const result = Math.random() < 0.5 ? "Cara" : "Cruz";
  await interaction.update({
    embeds: [buildCoinflipEmbed(result, interaction.user)],
    components: [buildCoinflipRow(authorId)],
  });
}

async function handleRollAgain(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const authorId = parts[2];
  const notation = parts.slice(3).join(":");

  if (!authorId || !notation) {
    await replyOldButton(interaction, "roll");
    return;
  }

  if (interaction.user.id !== authorId) {
    await replyNotAuthor(interaction, "roll");
    return;
  }

  const result = parseRoll(notation);

  if (!result) {
    await interaction.reply({
      content: "❌ La tirada original ya no es válida.",
      ephemeral: true,
    });
    return;
  }

  await interaction.update({
    embeds: [buildRollEmbed(result, interaction.user)],
    components: [buildRollRow(result.notation, authorId)],
  });
}

async function replyNotAuthor(
  interaction: ButtonInteraction,
  command: string
): Promise<void> {
  await interaction.reply({
    content: `❌ Solo quien usó \`/${command}\` puede repetirlo. Puedes hacer tu propia tirada con \`/${command}\`.`,
    ephemeral: true,
  });
}

async function replyOldButton(
  interaction: ButtonInteraction,
  command: string
): Promise<void> {
  await interaction.reply({
    content: `❌ Este botón es de una versión anterior. Vuelve a usar \`/${command}\` para tener uno nuevo.`,
    ephemeral: true,
  });
}

async function handleConfesionModal(
  interaction: ModalSubmitInteraction
): Promise<void> {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: "❌ Esta confesión solo funciona dentro de un servidor.",
      ephemeral: true,
    });
    return;
  }

  const channelId = getConfessionChannel(interaction.guildId);
  if (!channelId) {
    await interaction.reply({
      content: "📝 Un admin debe configurar el canal con `/confesion canal`.",
      ephemeral: true,
    });
    return;
  }

  const text = interaction.fields.getTextInputValue("texto").trim();
  if (!text) {
    await interaction.reply({
      content: "❌ La confesión no puede estar vacía.",
      ephemeral: true,
    });
    return;
  }

  const channel =
    interaction.guild.channels.cache.get(channelId) ??
    (await interaction.guild.channels.fetch(channelId).catch(() => null));

  if (!channel || !channel.isTextBased() || !channel.isSendable()) {
    await interaction.reply({
      content: "❌ El canal de confesiones ya no está disponible. Avisa a un admin.",
      ephemeral: true,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(pick(CONFESSION_COLORS))
    .setTitle("🤫 Confesión anónima")
    .setDescription(text)
    .setFooter({ text: "Enviada de forma anónima" })
    .setTimestamp();

  try {
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    await interaction.reply({
      content: "✅ Tu confesión se publicó de forma anónima.",
      ephemeral: true,
    });
  } catch (err) {
    console.error("[Social] No se pudo publicar la confesión:", err);
    await interaction.reply({
      content: "❌ No pude publicar la confesión. Intenta de nuevo más tarde.",
      ephemeral: true,
    });
  }
}
