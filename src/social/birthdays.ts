import { Client, EmbedBuilder } from "discord.js";
import { BIRTHDAY_MESSAGES, pick } from "./content";
import { getBirthdayChannel, getBirthdays, markBirthdayAnnounced } from "./store";

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

function dateKey(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

/**
 * Anuncia los cumpleaños de hoy en todos los servidores que tengan
 * un canal configurado. Es idempotente: `lastAnnounced` evita repetir
 * el anuncio el mismo día, incluso si el bot se reinicia.
 */
export async function checkBirthdays(client: Client): Promise<void> {
  const now = new Date();
  const key = dateKey(now);
  const day = now.getDate();
  const month = now.getMonth() + 1;

  for (const guild of client.guilds.cache.values()) {
    const channelId = getBirthdayChannel(guild.id);
    if (!channelId) continue;

    const pending = getBirthdays(guild.id).filter(
      (birthday) =>
        birthday.day === day &&
        birthday.month === month &&
        birthday.lastAnnounced !== key
    );
    if (pending.length === 0) continue;

    const channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));

    if (!channel || !channel.isTextBased() || !channel.isSendable()) {
      console.warn(
        `[Social] El canal de cumpleaños ${channelId} del guild ${guild.id} no está disponible.`
      );
      continue;
    }

    for (const birthday of pending) {
      const member = await guild.members.fetch(birthday.userId).catch(() => null);
      const name = member?.displayName ?? "alguien especial";

      const embed = new EmbedBuilder()
        .setColor(0xff7eb6)
        .setTitle("🎂 ¡Feliz cumpleaños!")
        .setDescription(
          [
            `Hoy está de cumpleaños **${name}** 🎉`,
            "",
            pick(BIRTHDAY_MESSAGES),
            "",
            `¡Felicidades, <@${birthday.userId}>! 🥳`,
          ].join("\n")
        )
        .setTimestamp();

      if (member) embed.setThumbnail(member.user.displayAvatarURL({ size: 128 }));

      try {
        await channel.send({ embeds: [embed], allowedMentions: { parse: ["users"] } });
        markBirthdayAnnounced(guild.id, birthday.userId, key);
        console.log(
          `[Social] Cumpleaños anunciado: ${birthday.userId} en el guild ${guild.id}`
        );
      } catch (err) {
        console.error(
          `[Social] No se pudo anunciar el cumpleaños de ${birthday.userId}:`,
          err
        );
      }
    }
  }
}

export function startBirthdayScheduler(client: Client): void {
  const run = () => {
    checkBirthdays(client).catch((err) =>
      console.error("[Social] Error revisando cumpleaños:", err)
    );
  };

  run();
  const timer = setInterval(run, CHECK_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
}
