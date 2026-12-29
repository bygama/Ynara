import type {
  EpisodicMemoryOut,
  MemoryItemOut,
  MemoryLayer,
  Mode,
  ProceduralMemoryOut,
  SemanticMemoryOut,
} from "@ynara/shared-schemas";
import { MODE_DESCRIPTORS } from "../modes";
import { humanizeKey } from "./timeline";

export type DetailMeta = { label: string; value: string };

/**
 * Lo que el detalle muestra de un ítem, ya resuelto por capa para que el JSX no
 * tenga ramas. `quote` es el texto grande (el recuerdo en sí); `dateIso` la
 * fecha canónica; `meta` las filas de contexto; `tags` los tópicos/valores;
 * `note` un aviso cuando aplica (sensible, sin reforzar); `mode` el modo de la
 * charla de la que salió un momento, si el backend lo dejó y es uno conocido.
 */
export type DetailPresentation = {
  quote: string;
  dateIso: string;
  /** Si el ítem nació de una conversación (para mostrar lo relacionado de esa charla). */
  fromSession: boolean;
  meta: DetailMeta[];
  tags: string[];
  note?: string;
  mode?: Mode;
};

/** Primera letra en mayúscula («ánimo bajo» → «Ánimo bajo»). */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Los valores sueltos de un dato del backend, en texto: una lista o un objeto
 * anidado se aplanan a sus hojas (nunca JSON, ni llaves ni comillas); `null`, lo
 * vacío y lo que no es texto, número o sí/no se descarta.
 */
function leafValues(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.flatMap(leafValues);
  if (typeof value === "object") return Object.values(value).flatMap(leafValues);
  if (typeof value === "boolean") return [value ? "Sí" : "No"];
  if (typeof value === "number") return Number.isFinite(value) ? [String(value)] : [];
  if (typeof value === "string") {
    const text = value.trim();
    return text ? [text] : [];
  }
  return [];
}

/**
 * Un dato con rótulo, en texto: una lista, sus valores separados por coma; un
 * objeto, cada subclave con su valor («desde 9 hs, hasta 11 hs»). Vacío si no
 * queda nada que mostrar.
 */
function describeValue(value: unknown): string {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value)
      .map(([key, inner]) => {
        const text = describeValue(inner);
        return text ? `${humanizeKey(key).toLowerCase()} ${text}` : "";
      })
      .filter(Boolean)
      .join(", ");
  }
  return leafValues(value).join(", ");
}

/** El dato con su rótulo («Preferencia: mañana»), o nada si está vacío. */
function labeled(key: string, value: unknown): string[] {
  const text = describeValue(value);
  return text ? [`${humanizeKey(key)}: ${text}`] : [];
}

/** Sin repetidos y en el orden en que llegaron (la lista los usa de `key`). */
function unique(tags: string[]): string[] {
  return [...new Set(tags)];
}

/**
 * Los datos de una costumbre (`value`): ahí la clave es parte del contenido
 * («Preferencia: mañana»), así que cada una va con su rótulo (`labeled`).
 */
function tagsFromValue(rec: Record<string, unknown>): string[] {
  return unique(Object.entries(rec).flatMap(([key, value]) => labeled(key, value)));
}

/**
 * Claves de `topics` que no se muestran como tema. El modo sale aparte, con su
 * nombre (`modeFromTopics`). El tono, la emoción o el ánimo son lecturas que el
 * resumen hace de la persona («vulnerable», «angustiado»): mostradas como una
 * etiqueta suenan a diagnóstico, así que no van a la pantalla. Las claves las
 * elige el modelo, así que se reconocen por palabra (`estado_emocional`, `mood`),
 * sin atrapar otras que las contienen (`trabajo_autonomo`).
 */
const HIDDEN_TOPIC_KEY =
  /^(modo|mode)$|(^|[_\s-])(tonos?|tones?|emoci\S*|emotion\S*|[aá]nimos?|sentim\S*|feelings?|moods?|humor)($|[_\s-])/;

/**
 * Los temas de un momento (`topics`, que arma el resumen con claves libres:
 * `{"temas": ["trabajo", "salud"], "modo": "bienestar"}`). Una lista va como sus
 * valores sueltos, cada uno un tema; un dato simple u objeto, con su rótulo
 * («Proyecto: omi»). Lo de `HIDDEN_TOPIC_KEY` no se muestra.
 */
function tagsFromTopics(rec: Record<string, unknown>): string[] {
  return unique(
    Object.entries(rec).flatMap(([key, value]) => {
      if (HIDDEN_TOPIC_KEY.test(key.trim().toLowerCase())) return [];
      if (Array.isArray(value)) return leafValues(value).map(capitalize);
      return labeled(key, value);
    }),
  );
}

/** El modo de la charla, si `topics` trae uno de los conocidos (`modo` o `mode`). */
function modeFromTopics(rec: Record<string, unknown>): Mode | undefined {
  const raw = rec.modo ?? rec.mode;
  if (typeof raw !== "string") return undefined;
  const id = raw.trim().toLowerCase();
  return MODE_DESCRIPTORS.find((mode) => mode.id === id)?.id;
}

function presentSemantic(item: SemanticMemoryOut): DetailPresentation {
  return {
    quote: item.content,
    dateIso: item.created_at,
    fromSession: item.source_session_id !== null,
    // `importance` es un puntaje interno (0 a 100) con el que se ordena la memoria:
    // a la persona no le dice nada, así que no va al detalle.
    meta: [],
    tags: [],
  };
}

function presentEpisodic(item: EpisodicMemoryOut): DetailPresentation {
  return {
    quote: item.summary,
    dateIso: item.occurred_at,
    fromSession: true,
    meta: [{ label: "Retención", value: `${item.retention_days} días` }],
    // En un recuerdo sensible los temas mismos pueden ser una lectura sobre la persona
    // («estado de ánimo bajo»): no se rotulan (DESIGN.md §12).
    tags: item.is_sensitive ? [] : tagsFromTopics(item.topics),
    note: item.is_sensitive ? "Recuerdo sensible — se guarda con cuidado extra." : undefined,
    mode: modeFromTopics(item.topics),
  };
}

function presentProcedural(item: ProceduralMemoryOut): DetailPresentation {
  return {
    quote: humanizeKey(item.key),
    dateIso: item.last_reinforced_at,
    fromSession: false,
    meta: [{ label: "Confianza", value: `${Math.round(item.confidence * 100)}%` }],
    tags: tagsFromValue(item.value),
    note: item.stale ? "Hace rato que no se refuerza." : undefined,
  };
}

/**
 * La dedicación que la persona eligió en la bienvenida (`DEDICATION_KEY` del backend). No es
 * texto libre: Hoy la lee como opción fija para ordenar las sugerencias.
 */
const DEDICATION_KEY = "onboarding.dedication";
const DEDICATIONS: Record<string, string> = {
  estudio: "estudio",
  trabajo: "trabajo",
  ambos: "estudio y trabajo",
  otro: "otra cosa",
};

/** ¿La contó la persona en la bienvenida, en vez de notarla Ynara? */
export function isFromOnboarding(item: Pick<ProceduralMemoryOut, "key">): boolean {
  return item.key === DEDICATION_KEY;
}

/** El nombre de una costumbre: «Foco horario», «A qué te dedicás». */
export function habitName(item: Pick<ProceduralMemoryOut, "key">): string {
  return isFromOnboarding(item) ? "A qué te dedicás" : humanizeKey(item.key);
}

/**
 * Una costumbre en una frase: su nombre con lo que Ynara notó. Un solo dato va sin su
 * rótulo interno («Foco horario: mañana»); varios, cada uno con el suyo («Descanso:
 * desde 22 hs, hasta 7 hs»). Sin datos, el nombre solo.
 */
export function habitPhrase(item: Pick<ProceduralMemoryOut, "key" | "value">): string {
  const values = Object.values(item.value);
  const raw = describeValue(values.length === 1 ? values[0] : item.value);
  const said = isFromOnboarding(item) ? (DEDICATIONS[raw] ?? raw) : raw;
  return said ? `${habitName(item)}: ${said}` : habitName(item);
}

/**
 * El único dato de texto de una costumbre, para poder corregirlo. `null` si tiene varios o
 * no es texto: ahí no hay un campo solo que mostrar. Tampoco la dedicación de la bienvenida,
 * que es una opción fija.
 */
export function habitText(
  item: Pick<ProceduralMemoryOut, "key" | "value">,
): { field: string; text: string } | null {
  if (isFromOnboarding(item)) return null;
  const entries = Object.entries(item.value);
  const [field, text] = entries[0] ?? [];
  return entries.length === 1 && field !== undefined && typeof text === "string"
    ? { field, text }
    : null;
}

/** Resuelve la presentación del detalle según la capa. */
export function presentDetail(layer: MemoryLayer, item: MemoryItemOut): DetailPresentation {
  if (layer === "semantic") return presentSemantic(item as SemanticMemoryOut);
  if (layer === "episodic") return presentEpisodic(item as EpisodicMemoryOut);
  return presentProcedural(item as ProceduralMemoryOut);
}
