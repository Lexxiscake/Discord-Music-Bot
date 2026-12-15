import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  User,
} from "discord.js";
import { InteractionAction } from "./content";
import { RollResult } from "./dice";
import { InteractionCounts } from "./store";
import { WyrPoll } from "./state";

export function buildInteractEmbed(
  author: User,
  target: User | null,
  action: InteractionAction,
  gif: string | null,
  counts?: InteractionCounts
): EmbedBuilder {
  const sentence = target
    ? `**${author.displayName}** ${action.verb} **${target.displayName}** ${action.emoji}`
    : `**${author.displayName}** ${action.soloVerb} ${action.emoji}`;

  const lines = [sentence];

  if (counts) {
    const totalLine = `🔢 **${counts.total}** ${counts.total === 1 ? "vez" : "veces"} en el servidor`;
    const pairLine =
      target && counts.pair > 0
        ? `👥 **${counts.pair}** entre ustedes`
        : null;
    lines.push("", [totalLine, pairLine].filter(Boolean).join(" · "));
  }

  const embed = new EmbedBuilder()
    .setColor(0xff8fb1)
    .setDescription(lines.join("\n"))
    .setFooter({ text: "Aiko • interacciones" })
    .setTimestamp();

  if (gif) embed.setImage(gif);
  return embed;
}

export function buildInteractReturnRow(
  actionKey: string,
  authorId: string,
  targetId: string
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`social:interact:return:${actionKey}:${authorId}:${targetId}`)
      .setLabel("🔁 Devolver")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function buildShipRow(
  user1Id: string,
  user2Id: string,
  requesterId: string
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`social:ship:${user1Id}:${user2Id}:${requesterId}`)
      .setLabel("🎲 Otra tirada")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function buildCoinflipEmbed(result: "Cara" | "Cruz", user: User): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle("🪙 Cara o cruz")
    .setDescription(`Salió **${result}** ${result === "Cara" ? "🌞" : "🌙"}`)
    .setFooter({ text: `Tirado por ${user.displayName}` })
    .setTimestamp();
}

export function buildCoinflipRow(authorId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`social:coinflip:${authorId}`)
      .setLabel("🪙 Otra vez")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function buildRollEmbed(result: RollResult, user: User): EmbedBuilder {
  const rolls = result.rolls.join(", ");
  const modifier =
    result.modifier === 0
      ? ""
      : result.modifier > 0
        ? ` + ${result.modifier}`
        : ` - ${Math.abs(result.modifier)}`;

  return new EmbedBuilder()
    .setColor(0x3498db)
    .setTitle("🎲 Tirada de dados")
    .setDescription(`**${result.notation}**\n\`[${rolls}]${modifier} = ${result.total}\``)
    .setFooter({ text: `Tirado por ${user.displayName}` })
    .setTimestamp();
}

export function buildRollRow(
  notation: string,
  authorId: string
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`social:roll:${authorId}:${notation}`)
      .setLabel("🎲 Otra vez")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function buildWyrEmbed(poll: WyrPoll): EmbedBuilder {
  const total = poll.a.size + poll.b.size;
  const pctA = total ? Math.round((poll.a.size / total) * 100) : 0;
  const pctB = total ? 100 - pctA : 0;
  const barA = "█".repeat(Math.round(pctA / 10)).padEnd(10, "░");
  const barB = "█".repeat(Math.round(pctB / 10)).padEnd(10, "░");

  return new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle("🤔 ¿Qué prefieres?")
    .setDescription(
      [
        `🅰️ **${poll.question.a}**`,
        `\`${barA}\` ${poll.a.size} voto(s) · ${pctA}%`,
        "",
        `🅱️ **${poll.question.b}**`,
        `\`${barB}\` ${poll.b.size} voto(s) · ${pctB}%`,
      ].join("\n")
    )
    .setFooter({
      text: total
        ? `${total} voto(s) · Puedes cambiar tu voto`
        : "Todavía no hay votos · Puedes cambiar tu voto",
    })
    .setTimestamp();
}

export function buildWyrRow(pollId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`social:wyr:a:${pollId}`)
      .setLabel("🅰️ Votar A")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`social:wyr:b:${pollId}`)
      .setLabel("🅱️ Votar B")
      .setStyle(ButtonStyle.Secondary)
  );
}

export function buildTodEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle("🎭 Verdad o reto")
    .setDescription("Elige una opción y Aiko decidirá tu destino... sin presión. O sí.")
    .setFooter({ text: "Aiko • verdad o reto" })
    .setTimestamp();
}

export function buildTodRow(again = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("social:tod:verdad")
      .setLabel(again ? "Otra verdad" : "😳 Verdad")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("social:tod:reto")
      .setLabel(again ? "Otro reto" : "🔥 Reto")
      .setStyle(ButtonStyle.Danger)
  );
}
