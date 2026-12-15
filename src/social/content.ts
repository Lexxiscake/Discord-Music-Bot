export interface InteractionAction {
  key: string;
  label: string;
  emoji: string;
  /** Frase cuando hay un usuario objetivo: "le da un abrazo a". */
  verb: string;
  /** Frase cuando no hay objetivo: "está bailando". */
  soloVerb: string;
  /** Reacción soportada por la API de GIFs. */
  gif: string;
  /** Si se puede usar sin mencionar a nadie. */
  solo: boolean;
}

export const INTERACTION_ACTIONS: InteractionAction[] = [
  {
    key: "hug",
    label: "Abrazar",
    emoji: "🤗",
    verb: "le da un abrazo a",
    soloVerb: "necesita un abrazo",
    gif: "hug",
    solo: false,
  },
  {
    key: "pat",
    label: "Acariciar",
    emoji: "🫳",
    verb: "acaricia a",
    soloVerb: "acaricia el aire",
    gif: "pat",
    solo: false,
  },
  {
    key: "cuddle",
    label: "Mimo",
    emoji: "🥰",
    verb: "se acurruca con",
    soloVerb: "se acurruca",
    gif: "cuddle",
    solo: false,
  },
  {
    key: "kiss",
    label: "Beso",
    emoji: "😘",
    verb: "le da un beso a",
    soloVerb: "manda un beso al aire",
    gif: "kiss",
    solo: false,
  },
  {
    key: "blowkiss",
    label: "Beso volado",
    emoji: "😽",
    verb: "le manda un beso volado a",
    soloVerb: "manda besos volados",
    gif: "kiss",
    solo: false,
  },
  {
    key: "slap",
    label: "Bofetada",
    emoji: "👋",
    verb: "le da una bofetada de broma a",
    soloVerb: "está dando golpes al aire",
    gif: "slap",
    solo: false,
  },
  {
    key: "bonk",
    label: "Coscorrón",
    emoji: "🔨",
    verb: "le da un coscorrón de broma a",
    soloVerb: "está golpeando el aire",
    gif: "punch",
    solo: false,
  },
  {
    key: "kick",
    label: "Patada",
    emoji: "🦵",
    verb: "le da una patada de broma a",
    soloVerb: "patea el aire",
    gif: "slap",
    solo: false,
  },
  {
    key: "punch",
    label: "Puñetazo",
    emoji: "👊",
    verb: "le da un puñetazo de broma a",
    soloVerb: "está sombreando el aire",
    gif: "punch",
    solo: false,
  },
  {
    key: "poke",
    label: "Toque",
    emoji: "👉",
    verb: "le da un toque a",
    soloVerb: "está tocando el aire",
    gif: "poke",
    solo: false,
  },
  {
    key: "tickle",
    label: "Cosquillas",
    emoji: "🤭",
    verb: "le hace cosquillas a",
    soloVerb: "se está riendo solo",
    gif: "tickle",
    solo: false,
  },
  {
    key: "wave",
    label: "Saludar",
    emoji: "👋",
    verb: "saluda a",
    soloVerb: "está saludando",
    gif: "wave",
    solo: true,
  },
  {
    key: "highfive",
    label: "Choca esos cinco",
    emoji: "🙌",
    verb: "choca esos cinco con",
    soloVerb: "busca una mano para chocar",
    gif: "handhold",
    solo: false,
  },
  {
    key: "dance",
    label: "Bailar",
    emoji: "💃",
    verb: "baila con",
    soloVerb: "está bailando",
    gif: "dance",
    solo: true,
  },
  {
    key: "cry",
    label: "Llorar",
    emoji: "😭",
    verb: "llora con",
    soloVerb: "está llorando",
    gif: "cry",
    solo: true,
  },
  {
    key: "laugh",
    label: "Reír",
    emoji: "😂",
    verb: "se ríe con",
    soloVerb: "se está riendo",
    gif: "laugh",
    solo: true,
  },
  {
    key: "blush",
    label: "Sonrojarse",
    emoji: "😳",
    verb: "se sonroja por",
    soloVerb: "se está sonrojando",
    gif: "blush",
    solo: true,
  },
  {
    key: "smile",
    label: "Sonreír",
    emoji: "😊",
    verb: "le sonríe a",
    soloVerb: "está sonriendo",
    gif: "smile",
    solo: true,
  },
  {
    key: "wink",
    label: "Guiño",
    emoji: "😉",
    verb: "le guiña el ojo a",
    soloVerb: "está guiñando el ojo",
    gif: "wink",
    solo: true,
  },
  {
    key: "bite",
    label: "Morder",
    emoji: "😬",
    verb: "muerde de broma a",
    soloVerb: "está mordiendo el aire",
    gif: "bite",
    solo: false,
  },
  {
    key: "handhold",
    label: "Tomar de la mano",
    emoji: "🤝",
    verb: "toma de la mano a",
    soloVerb: "busca una mano que tomar",
    gif: "handhold",
    solo: false,
  },
  {
    key: "happy",
    label: "Feliz",
    emoji: "🥳",
    verb: "está feliz con",
    soloVerb: "está feliz",
    gif: "happy",
    solo: true,
  },
  {
    key: "pout",
    label: "Puchero",
    emoji: "😤",
    verb: "le hace pucheros a",
    soloVerb: "está haciendo pucheros",
    gif: "pout",
    solo: true,
  },
  {
    key: "shy",
    label: "Tímido",
    emoji: "🙈",
    verb: "se pone tímido con",
    soloVerb: "está en modo tímido",
    gif: "shy",
    solo: true,
  },
  {
    key: "sleep",
    label: "Dormir",
    emoji: "😴",
    verb: "se duerme al lado de",
    soloVerb: "se fue a dormir",
    gif: "sleep",
    solo: true,
  },
];

export const INTERACTION_MAP: Record<string, InteractionAction> = Object.fromEntries(
  INTERACTION_ACTIONS.map((action) => [action.key, action])
);

export const INTERACTION_CHOICES = INTERACTION_ACTIONS.map((action) => ({
  name: `${action.emoji} ${action.label}`,
  value: action.key,
}));

export const EIGHT_BALL_RESPONSES = [
  "Sí, definitivamente.",
  "Sin duda alguna.",
  "Puedes contar con ello.",
  "Casi seguro que sí.",
  "Probablemente sí.",
  "Las señales apuntan a que sí.",
  "No lo veo claro.",
  "Pregunta de nuevo más tarde.",
  "Mejor no te lo digo ahora.",
  "No cuentes con ello.",
  "Mi respuesta es no.",
  "Muy dudoso.",
  "Concéntrate y vuelve a preguntar.",
  "El universo dice que sí.",
  "El universo dice que no.",
  "Hazlo, pero con cuidado.",
  "Sí, pero invita.",
  "No, pero gracias por preguntar.",
  "Definitivamente maybe.",
  "Hoy no, mañana quizá.",
  "Confía en tu instinto.",
  "Eso ni yo lo sé.",
  "La respuesta está en la cola de música.",
  "Sí, y pon una canción para celebrarlo.",
];

export const TRUTHS = [
  "¿Cuál fue la última mentira que dijiste?",
  "¿Qué es lo más vergonzoso que has buscado en internet?",
  "¿A quién del servidor le pedirías un abrazo ahora mismo?",
  "¿Cuál es tu canción más escuchada en secreto?",
  "¿Qué talento oculto tienes?",
  "¿Cuál fue tu peor cita o salida?",
  "¿Qué comida no compartirías nunca?",
  "¿Cuál es tu mayor miedo?",
  "¿Qué serie has visto más de tres veces?",
  "¿A quién le darías un beso en la frente?",
  "¿Cuál es el mensaje más raro que has recibido?",
  "¿Qué harías con 24 horas sin internet?",
  "¿Cuál es tu guilty pleasure musical?",
  "¿Qué opinas realmente del último anime que viste?",
  "¿Cuál es tu mayor red flag?",
  "¿Qué personaje ficticio te parece más atractivo?",
  "¿Cuál fue la última vez que lloraste con una película?",
  "¿Qué canción te recuerda a alguien del servidor?",
  "¿Cuál es tu plan perfecto para una noche libre?",
  "¿Qué es lo primero que miras en una persona?",
  "¿Cuál es el apodo más raro que te han puesto?",
  "¿Qué canción te da vergüenza que te guste?",
];

export const DARES = [
  "Escribe un mensaje con emojis y sin vocales.",
  "Manda un audio cantando el estribillo de tu canción favorita.",
  "Imita a un personaje de anime durante el próximo minuto.",
  "Haz una pose de anime y describe cómo te sientes.",
  "Escribe un poema de cuatro líneas dedicado al último miembro que habló.",
  "Cambia tu estado de Discord a una frase ridícula durante 10 minutos.",
  "Menciona a alguien y dile tres cosas bonitas.",
  "Cuenta un chiste malo.",
  "Habla como robot durante los próximos cinco mensajes.",
  "Manda el sticker o emoji que más uses.",
  "Haz una recomendación de canción y explica por qué.",
  "Escribe tu nombre al revés tres veces.",
  "Haz una declaración dramática sobre por qué el agua es mojada.",
  "Pon tu canción favorita y describe el primer recuerdo que te venga.",
  "Escribe un mensaje solo con mayúsculas y signos de exclamación.",
  "Dibuja un corazón en ASCII y mándalo.",
  "Cuenta algo que te dé risa de ti mismo.",
  "Haz una imitación cariñosa de otro miembro del servidor.",
  "Manda un mensaje de buenos días aunque sea de noche.",
  "Elige a alguien y hazle un cumplido por su avatar.",
  "Escribe una frase de película y que el chat la adivine.",
  "Manda el emoji que mejor te represente hoy.",
];

export interface WouldYouRatherQuestion {
  a: string;
  b: string;
}

export const WYR_QUESTIONS: WouldYouRatherQuestion[] = [
  { a: "Tener voz de anime para siempre", b: "Hablar como robot durante una semana" },
  { a: "Poder volar a 2 km/h", b: "Teletransportarte solo a lugares que ya conoces" },
  { a: "Escuchar la misma canción durante un año", b: "No volver a escuchar música nunca" },
  { a: "Tener un gato que habla", b: "Tener un perro que cocina" },
  { a: "Vivir sin internet", b: "Vivir sin música" },
  { a: "Ser famoso por un meme", b: "Ser desconocido para siempre" },
  { a: "Dormir 2 horas y descansar como 8", b: "No necesitar dormir pero tener sueño siempre" },
  { a: "Comer pizza todos los días", b: "No volver a comer pizza nunca" },
  { a: "Tener superpoderes solo los martes", b: "Ser invisible los fines de semana" },
  { a: "Que tu crush vea tu historial de búsquedas", b: "Que vea tu playlist secreta" },
  { a: "Trabajar en lo que amas con mal sueldo", b: "Trabajar en algo que odias con buen sueldo" },
  { a: "Un botón que te da 1000€ pero borra un recuerdo", b: "No tener ningún botón" },
  { a: "Saber la fecha de tu muerte", b: "No saber nada de tu futuro" },
  { a: "Hablar todos los idiomas pero cantar fatal", b: "Cantar increíble pero no hablar ninguno" },
  { a: "Vivir en un anime", b: "Vivir en un videojuego" },
  { a: "Tener un dragón mascota", b: "Tener un unicornio que hace café" },
  { a: "Que todos vean tus pensamientos durante un día", b: "Que todos lean tus mensajes durante un año" },
  { a: "Retroceder 5 minutos una vez al día", b: "Pausar el tiempo 10 segundos al día" },
  { a: "Ser el protagonista de un isekai", b: "Ser el villano con estilo" },
  { a: "Comer solo comida dulce", b: "Comer solo comida salada" },
  { a: "Tener una mascota que habla", b: "Tener una mascota que vuela" },
  { a: "Que Aiko te dedique una canción", b: "Que Aiko te haga un ship con tu crush" },
];

export const SHIP_COMMENTS = [
  { min: 0, max: 9, text: "💔 Mejor queden como amigos." },
  { min: 10, max: 24, text: "😬 Hay que trabajarlo mucho." },
  { min: 25, max: 39, text: "🤔 Puede que haya algo, pero no está claro." },
  { min: 40, max: 54, text: "💕 Hay potencial, sigan hablando." },
  { min: 55, max: 69, text: "💖 Buena química." },
  { min: 70, max: 84, text: "💘 Muy compatibles." },
  { min: 85, max: 94, text: "💍 Esto huele a boda." },
  { min: 95, max: 100, text: "💞 Almas gemelas." },
];

export const BIRTHDAY_MESSAGES = [
  "Que tengas un día tan increíble como tú.",
  "Aiko te manda un abrazo virtual gigante.",
  "Hoy toca celebrar, cantar y comer pastel.",
  "Espero que este año venga lleno de cosas buenas.",
  "¡Que la pases genial y te consientan mucho!",
  "Un año más de existir y seguir dando magia al servidor.",
  "Hoy el server tiene un motivo extra para celebrar.",
  "Que nunca te falten música, risas y abrazos.",
];

export const CONFESSION_COLORS = [0xff7eb6, 0x9b59b6, 0x5dade2, 0xf5b041, 0x58d68d];

export function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}
