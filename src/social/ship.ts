import { EmbedBuilder, User } from "discord.js";
import { SHIP_COMMENTS } from "./content";

function cleanName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function shipPercent(a: string, b: string, salt: string): number {
  const key = [a, b].sort().join(":") + ":" + salt;
  let hash = 2166136261;

  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return Math.abs(hash) % 101;
}

export function buildShipName(a: User, b: User): string {
  const first = cleanName(a.displayName || a.username);
  const second = cleanName(b.displayName || b.username);

  if (a.id === b.id) return "AmorPropio";

  const left = first.slice(0, Math.max(2, Math.ceil(first.length / 2))) || "Aiko";
  const right = second.slice(Math.floor(second.length / 2)) || "Neko";
  const combined = (left + right).slice(0, 32);

  return combined.charAt(0).toUpperCase() + combined.slice(1);
}

export function shipBar(percent: number): string {
  const filled = Math.max(0, Math.min(10, Math.round(percent / 10)));
  return "█".repeat(filled) + "░".repeat(10 - filled);
}

export function buildShipEmbed(
  a: User,
  b: User,
  percent: number,
  requester: User
): EmbedBuilder {
  const comment = SHIP_COMMENTS.find((entry) => percent >= entry.min && percent <= entry.max);
  const name = buildShipName(a, b);

  return new EmbedBuilder()
    .setColor(percent >= 70 ? 0xff4f9a : percent >= 40 ? 0xff8fb1 : 0x8e7cc3)
    .setTitle("💘 Resultado del ship")
    .setDescription(
      [
        `**${a.displayName}** + **${b.displayName}**`,
        "",
        `### ${name} 💞`,
        `\`${shipBar(percent)}\` **${percent}%**`,
        "",
        comment?.text ?? "💫 El destino dirá.",
      ].join("\n")
    )
    .setThumbnail(a.displayAvatarURL({ size: 128 }))
    .setFooter({
      text: `Pedido por ${requester.displayName} · solo quien pidió puede repetir`,
      iconURL: requester.displayAvatarURL({ size: 64 }),
    })
    .setTimestamp();
}
