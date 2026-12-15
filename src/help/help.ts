import {
  ActionRowBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  StringSelectMenuOptionBuilder,
} from "discord.js";

type HelpCategory = "inicio" | "musica" | "social" | "juegos" | "video";

const HELP_SELECT_ID = "aiko:help:select";

const CATEGORY_LABELS: Record<HelpCategory, string> = {
  inicio: "Inicio",
  musica: "Música",
  social: "Social",
  juegos: "Juegos",
  video: "Video",
};

const CATEGORY_EMOJIS: Record<HelpCategory, string> = {
  inicio: "🏠",
  musica: "🎵",
  social: "🤗",
  juegos: "🎲",
  video: "🎬",
};

const CATEGORY_DESCRIPTIONS: Record<HelpCategory, string> = {
  inicio: "Qué es Aiko y por dónde empezar",
  musica: "Reproducir, cola, controles y panel",
  social: "Interacciones, abrazos, ships y cumpleaños",
  juegos: "Dados, verdad o reto, encuestas y más",
  video: "Clips en el chat y la Activity de video",
};

export const helpCommandDefinition = new SlashCommandBuilder()
  .setName("ayuda")
  .setDescription("Todo lo que Aiko puede hacer, con ejemplos 📖")
  .toJSON();

export function isHelpComponent(interaction: unknown): interaction is StringSelectMenuInteraction {
  return (
    typeof interaction === "object" &&
    interaction !== null &&
    "isStringSelectMenu" in interaction &&
    (interaction as StringSelectMenuInteraction).isStringSelectMenu() &&
    (interaction as StringSelectMenuInteraction).customId === HELP_SELECT_ID
  );
}

function buildCategoryEmbed(category: HelpCategory): EmbedBuilder {
  if (category === "inicio") {
    return new EmbedBuilder()
      .setColor(0xff8fb1)
      .setTitle("🤍 Hola, soy Aiko")
      .setDescription(
        [
          "Tu bot de **música**, **video**, **abrazos** y **juegos** para el servidor.",
          "",
          "Elige una categoría en el menú de abajo para ver los comandos con ejemplos.",
        ].join("\n")
      )
      .addFields(
        {
          name: "🎵 Música",
          value: "Reproduce YouTube/Spotify, gestiona la cola y usa el panel con botones.",
        },
        {
          name: "🎬 Video",
          value: "Corta momentos de un video y mándalos al chat. También tengo una Activity para ver juntos.",
        },
        {
          name: "🤗 Social",
          value: "Abrazos, toques, besos y demás con GIFs, contadores y rankings.",
        },
        {
          name: "🎲 Juegos",
          value: "Dados, bola mágica, verdad o reto, cara o cruz y ¿qué prefieres?",
        },
        {
          name: "💡 Tips rápidos",
          value: [
            "• `/panel` abre los controles de música.",
            "• `/interact` tiene 25 interacciones con GIF.",
            "• `/clip` recorta un momento en MP4 o GIF.",
            "• Los botones son la forma más rápida de usar a Aiko.",
          ].join("\n"),
        }
      )
      .setFooter({ text: "Aiko • ayuda interactiva" })
      .setTimestamp();
  }

  if (category === "musica") {
    return new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle("🎵 Música")
      .setDescription("Todo lo necesario para poner ambiente en el servidor.")
      .addFields(
        {
          name: "Reproducir",
          value: [
            "`/play <canción o URL>` — busca y reproduce (YouTube, Spotify, SoundCloud).",
            "`/panel` — abre el panel con botones: pausa, salta, para, shuffle, loop y cola.",
            "`/queue` — muestra la cola actual.",
            "`/nowplaying` — canción actual con barra de progreso.",
          ].join("\n"),
        },
        {
          name: "Control",
          value: [
            "`/pause` · `/resume` — pausa o reanuda.",
            "`/skip` · `/stop` — salta la canción o detiene todo.",
            "`/seek <1:30>` — salta a un momento concreto.",
            "`/shuffle` · `/loopplaylist` — aleatorio y loop.",
          ].join("\n"),
        },
        {
          name: "Ejemplo",
          value: "`/play opening de jujutsu kaisen` y luego abre `/panel`.",
        }
      )
      .setFooter({ text: "Aiko • música" })
      .setTimestamp();
  }

  if (category === "social") {
    return new EmbedBuilder()
      .setColor(0xff8fb1)
      .setTitle("🤗 Social")
      .setDescription("Interacciones con GIFs de anime, contadores y rankings.")
      .addFields(
        {
          name: "Interacciones",
          value: [
            "`/interact <acción> [usuario]` — abraza, acaricia, besa, hace cosquillas...",
            "`/abrazos [usuario] [acción]` — consulta contadores y rankings.",
            "`/ship <usuario1> [usuario2]` — compatibilidad con barra y botón de otra tirada.",
          ].join("\n"),
        },
        {
          name: "Comunidad",
          value: [
            "`/confesion` — envía una confesión anónima al canal configurado.",
            "`/cumple set` — guarda tu cumpleaños y Aiko lo anunciará.",
            "`/cumple lista` — consulta los cumpleaños del servidor.",
          ].join("\n"),
        },
        {
          name: "Detalle",
          value: "Cada interacción muestra cuántas veces ha pasado en el servidor y entre ustedes. Solo quien recibe puede devolverla.",
        }
      )
      .setFooter({ text: "Aiko • social" })
      .setTimestamp();
  }

  if (category === "juegos") {
    return new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle("🎲 Juegos y decisiones")
      .setDescription("Para cuando el chat no se decide o hay que romper el hielo.")
      .addFields(
        {
          name: "Azar",
          value: [
            "`/8ball <pregunta>` — la bola mágica responde.",
            "`/choose pizza | sushi | tacos` — elige entre varias opciones.",
            "`/coinflip` · `/roll 2d20+3` · `/dados` — monedas y dados.",
          ].join("\n"),
        },
        {
          name: "Juegos",
          value: [
            "`/wouldyourather` — encuesta A/B con votos en vivo.",
            "`/truthordare` — verdad o reto con botones.",
            "`/ship` — también cuenta como juego, pero con sentimiento.",
          ].join("\n"),
        },
        {
          name: "Ejemplo",
          value: "`/wouldyourather` y que el chat vote con 🅰️ o 🅱️.",
        }
      )
      .setFooter({ text: "Aiko • juegos" })
      .setTimestamp();
  }

  return new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle("🎬 Video")
    .setDescription(
      "Aiko puede mostrar video dentro de Discord con la **Activity** y mandar clips al chat."
    )
    .addFields(
      {
        name: "Clip en el chat",
        value: [
          "`/clip <url> [inicio] [fin] [duración] [formato]` — recorta y manda el momento.",
          "Ejemplo: `/clip url:https://youtu.be/... inicio:3:15 fin:4:00`",
          "MP4: 3–60 s con audio. GIF: 3–10 s, sin audio y en bucle.",
          "Añade `formato:gif` para GIF. Se comprime solo si pesa demasiado.",
        ].join("\n"),
      },
      {
        name: "Activity (ver juntos)",
        value: [
          "1. Entra a un canal de voz.",
          "2. Abre el panel de **Actividades** de Discord.",
          "3. Elige **Aiko** y disfruta de YouTube o de un vídeo directo con todo el canal.",
          "La cola y la posición del vídeo se sincronizan para todos.",
        ].join("\n"),
      },
      {
        name: "Idea",
        value: "Usa `/clip` para compartir el momento exacto y luego abre la Activity para verlo completo con el servidor.",
      }
    )
    .setFooter({ text: "Aiko • video" })
    .setTimestamp();
}

function buildHelpComponents(category: HelpCategory): ActionRowBuilder<StringSelectMenuBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(HELP_SELECT_ID)
    .setPlaceholder("Elige una categoría…")
    .addOptions(
      (Object.keys(CATEGORY_LABELS) as HelpCategory[]).map((key) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(CATEGORY_LABELS[key])
          .setDescription(CATEGORY_DESCRIPTIONS[key])
          .setEmoji(CATEGORY_EMOJIS[key])
          .setValue(key)
          .setDefault(key === category)
      )
    );

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function buildHelpReply(category: HelpCategory = "inicio") {
  return {
    embeds: [buildCategoryEmbed(category)],
    components: [buildHelpComponents(category)],
  };
}

export async function handleHelpCommand(
  interaction: ChatInputCommandInteraction
): Promise<void> {
  await interaction.reply({ ...buildHelpReply("inicio"), ephemeral: true });
}

export async function handleHelpComponent(
  interaction: StringSelectMenuInteraction
): Promise<void> {
  const selected = interaction.values[0] as HelpCategory;
  const category = selected in CATEGORY_LABELS ? selected : "inicio";
  await interaction.update(buildHelpReply(category));
}
