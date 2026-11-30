// ─────────────────────────────────────────────
// CANCIONES ESPECIALES (Actividad de Discord)
// ─────────────────────────────────────────────
// Cada regla define un GIF y los criterios para mostrarlo.
//
// - `identifiers`: lista de track.info.identifier exactos (YouTube video ID,
//   SoundCloud ID...). Vacía por ahora; se rellena cuando el log confirme el ID.
// - `titleGroups`: cada grupo es una lista de palabras clave que deben
//   aparecer TODAS en el título normalizado.
//
// La normalización pasa a minúsculas, quita acentos y símbolos.

export interface SpecialSongInfo {
  title?: string | null;
  identifier?: string | null;
  sourceName?: string | null;
  uri?: string | null;
}

export interface SpecialSongRule {
  /** Nombre interno de la regla (para logs). */
  name: string;
  /** Ruta pública del GIF servido por Express. */
  gif: string;
  /** Identifiers exactos que activan la regla. */
  identifiers: string[];
  /** Grupos de palabras clave; basta con que un grupo coincida entero. */
  titleGroups: string[][];
}

export interface SpecialSongMatch {
  rule: SpecialSongRule;
  matchedBy: "identifier" | "title";
}

export const SPECIAL_SONGS: SpecialSongRule[] = [
  {
    name: "ardilla-california",
    gif: "/ardilla.gif",
    identifiers: [],
    titleGroups: [["vaguens", "california"]],
  },
];

/**
 * Normaliza texto para comparar: minúsculas, sin acentos ni símbolos.
 * "Los Vaguens - California | Amor, es tan corto..." → "los vaguens california amor es tan corto"
 */
export function normalizeForMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // quita diacríticos
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s{2,}/g, " ");
}

function matchesTitle(info: SpecialSongInfo, rule: SpecialSongRule): boolean {
  const title = normalizeForMatch(info.title ?? "");
  if (!title) return false;

  return rule.titleGroups.some((group) =>
    group.every((keyword) => title.includes(normalizeForMatch(keyword)))
  );
}

/**
 * Devuelve la regla que coincide con el track, o null.
 * Prioriza la coincidencia por identifier sobre la de título.
 */
export function matchSpecialSong(info: SpecialSongInfo): SpecialSongMatch | null {
  const identifier = info.identifier?.trim();

  if (identifier) {
    for (const rule of SPECIAL_SONGS) {
      if (rule.identifiers.includes(identifier)) {
        return { rule, matchedBy: "identifier" };
      }
    }
  }

  for (const rule of SPECIAL_SONGS) {
    if (matchesTitle(info, rule)) {
      return { rule, matchedBy: "title" };
    }
  }

  return null;
}
