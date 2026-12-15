import { SlashCommandBuilder } from "discord.js";
import { INTERACTION_CHOICES } from "./content";

const ACCION_OPTION_DESCRIPTION = "Qué interacción quieres hacer";
const USUARIO_OPTION_DESCRIPTION = "La persona con la que interactúas";

export const socialCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("interact")
    .setDescription("Haz una interacción con GIF y contador de veces 🤗")
    .addStringOption((opt) =>
      opt
        .setName("accion")
        .setDescription(ACCION_OPTION_DESCRIPTION)
        .setRequired(true)
        .addChoices(...INTERACTION_CHOICES)
    )
    .addUserOption((opt) =>
      opt.setName("usuario").setDescription(USUARIO_OPTION_DESCRIPTION).setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("ship")
    .setDescription("Calcula la compatibilidad entre dos personas 💘")
    .addUserOption((opt) =>
      opt.setName("usuario1").setDescription("Primera persona").setRequired(true)
    )
    .addUserOption((opt) =>
      opt.setName("usuario2").setDescription("Segunda persona (por defecto tú)").setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("8ball")
    .setDescription("Pregúntale a la bola mágica 🎱")
    .addStringOption((opt) =>
      opt.setName("pregunta").setDescription("Tu pregunta").setRequired(true).setMaxLength(300)
    ),

  new SlashCommandBuilder()
    .setName("choose")
    .setDescription("Elige una opción al azar 🎯")
    .addStringOption((opt) =>
      opt
        .setName("opciones")
        .setDescription("Opciones separadas con | (ej: pizza | sushi | tacos)")
        .setRequired(true)
        .setMaxLength(900)
    ),

  new SlashCommandBuilder()
    .setName("coinflip")
    .setDescription("Lanza una moneda al aire 🪙"),

  new SlashCommandBuilder()
    .setName("roll")
    .setDescription("Tira dados con notación tipo 2d20+3 🎲")
    .addStringOption((opt) =>
      opt
        .setName("dados")
        .setDescription("Notación de dados (ej: 1d100, 2d20+3). Por defecto 1d100")
        .setRequired(false)
        .setMaxLength(20)
    ),

  new SlashCommandBuilder()
    .setName("dados")
    .setDescription("Tira varios dados de forma sencilla 🎲")
    .addIntegerOption((opt) =>
      opt
        .setName("cantidad")
        .setDescription("Cuántos dados tirar (1-20)")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(20)
    )
    .addIntegerOption((opt) =>
      opt
        .setName("caras")
        .setDescription("Cuántas caras tiene cada dado (2-1000)")
        .setRequired(false)
        .setMinValue(2)
        .setMaxValue(1000)
    ),

  new SlashCommandBuilder()
    .setName("wouldyourather")
    .setDescription("¿Qué prefieres? Vota con botones 🤔"),

  new SlashCommandBuilder()
    .setName("truthordare")
    .setDescription("Verdad o reto 🎭")
    .addStringOption((opt) =>
      opt
        .setName("tipo")
        .setDescription("Elige directamente verdad o reto")
        .setRequired(false)
        .addChoices(
          { name: "😳 Verdad", value: "verdad" },
          { name: "🔥 Reto", value: "reto" }
        )
    ),

  new SlashCommandBuilder()
    .setName("confesion")
    .setDescription("Envía una confesión anónima al canal configurado 🤫")
    .addSubcommand((sub) =>
      sub.setName("enviar").setDescription("Escribe una confesión y publícala de forma anónima")
    )
    .addSubcommand((sub) =>
      sub
        .setName("canal")
        .setDescription("Configura el canal de confesiones (requiere Gestionar servidor)")
        .addChannelOption((opt) =>
          opt.setName("canal").setDescription("Canal de texto para confesiones").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName("config").setDescription("Muestra el canal de confesiones actual")
    ),

  new SlashCommandBuilder()
    .setName("cumple")
    .setDescription("Guarda y consulta cumpleaños 🎂")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Guarda tu cumpleaños")
        .addIntegerOption((opt) =>
          opt
            .setName("dia")
            .setDescription("Día del mes (1-31)")
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(31)
        )
        .addIntegerOption((opt) =>
          opt
            .setName("mes")
            .setDescription("Mes (1-12)")
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(12)
        )
    )
    .addSubcommand((sub) =>
      sub.setName("borrar").setDescription("Borra tu cumpleaños guardado")
    )
    .addSubcommand((sub) =>
      sub
        .setName("canal")
        .setDescription("Configura el canal de anuncios de cumpleaños")
        .addChannelOption((opt) =>
          opt.setName("canal").setDescription("Canal de texto").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName("lista").setDescription("Muestra los cumpleaños registrados")
    ),

  new SlashCommandBuilder()
    .setName("abrazos")
    .setDescription("Estadísticas, contadores y rankings de interacciones 🤗")
    .addUserOption((opt) =>
      opt
        .setName("usuario")
        .setDescription("Consulta las estadísticas de esta persona")
        .setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName("accion")
        .setDescription("Filtra por un tipo de interacción")
        .setRequired(false)
        .addChoices(...INTERACTION_CHOICES)
    )
    .addStringOption((opt) =>
      opt
        .setName("tipo")
        .setDescription("Ranking de interacciones dadas o recibidas")
        .setRequired(false)
        .addChoices(
          { name: "🤲 Dadas", value: "given" },
          { name: "💝 Recibidas", value: "received" }
        )
    ),
].map((command) => command.toJSON());
