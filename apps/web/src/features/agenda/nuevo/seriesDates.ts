import { fetchEventById } from "@ynara/core/features/agenda";
import type { AgendaEvent } from "@ynara/shared-schemas";
import { hasDate } from "./eventView";

/** El último cambio en camino de cada evento: el que sigue del mismo lo espera. */
const last = new Map<string, Promise<unknown>>();

/**
 * Corre los cambios de un evento de a uno. Las fechas salteadas se guardan todas juntas: dos
 * cambios que leen antes de que el otro guarde se pisan y se pierde una fecha. Es de la página
 * y no de la hoja: «Deshacer» sigue andando después de cambiar de pantalla.
 */
export function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
  const mine = (last.get(id) ?? Promise.resolve()).then(work, work);
  last.set(id, mine);
  const done = () => {
    if (last.get(id) === mine) last.delete(id);
  };
  mine.then(done, done);
  return mine;
}

/** Cómo salió devolver una fecha. `changed`: la serie ya no la tiene. `unknown`: no se sabe. */
type Returned = "yes" | "changed" | "no" | "unknown";

export const NOT_UNDONE: Record<Exclude<Returned, "yes">, string> = {
  changed: "No pude deshacerlo: la serie cambió y esa fecha ya no es suya.",
  no: "No pude deshacerlo.",
  unknown: "No sé si se deshizo. Fijate en la agenda.",
};

type SkippedDate = {
  id: string;
  /** La línea que la saltea. */
  line: string | undefined;
  at: Date;
  save: (recurrence: string[]) => Promise<AgendaEvent>;
};

/**
 * Devuelve a su serie una fecha salteada, con lo que haya guardado ahora. Un guardado sin
 * respuesta pudo haber entrado: se vuelve a leer y, si no entró, se prueba una vez más.
 */
async function returnDate({ id, line, at, save }: SkippedDate): Promise<Returned> {
  for (let tries = 0; ; tries++) {
    let series: AgendaEvent | null;
    try {
      series = await fetchEventById(id);
    } catch {
      return tries ? "unknown" : "no";
    }
    const lines = series?.recurrence ?? [];
    const recurrence = lines.filter((l) => l !== line);
    if (!series || !hasDate({ ...series, recurrence }, at)) return "changed";
    if (recurrence.length === lines.length) return "yes";
    if (tries === 2) return "no";
    try {
      return hasDate(await save(recurrence), at) ? "yes" : "changed";
    } catch {
      // Se vuelve a leer.
    }
  }
}

/** Deshace un salteo. Devuelve qué decir si no salió. */
export async function undoSkip(date: SkippedDate): Promise<string | null> {
  const back = await returnDate(date);
  return back === "yes" ? null : NOT_UNDONE[back];
}

const KEPT = [
  "title",
  "duration_min",
  "mode",
  "status",
  "location",
  "notes",
  "meeting_url",
] as const;

/** ¿Sigue como quedó al moverlo? */
const untouched = (a: AgendaEvent, b: AgendaEvent) =>
  Date.parse(a.start_at) === Date.parse(b.start_at) &&
  !b.recurrence?.length &&
  KEPT.every((key) => (a[key] ?? null) === (b[key] ?? null));

/**
 * Deshace mover una sola fecha: vuelve a la serie y recién ahí se borra el evento suelto, así
 * nunca se pierde. Devuelve qué decir si no salió.
 */
export async function undoMove(
  date: SkippedDate,
  loose: AgendaEvent,
  remove: () => Promise<void>,
): Promise<string | null> {
  let now: AgendaEvent | null;
  try {
    now = await fetchEventById(loose.id);
  } catch {
    return NOT_UNDONE.no;
  }
  if (now && !untouched(loose, now)) {
    return "Cambiaste ese evento después de moverlo: lo dejé como está.";
  }
  const back = await returnDate(date);
  if (back === "changed" && now) return "La serie cambió: dejé la fecha donde la moviste.";
  if (back !== "yes") return NOT_UNDONE[back];
  if (!now) return null;
  try {
    // Repetirlo no cambia nada: si ya no estaba, cuenta como borrado.
    await remove().catch(remove);
    return null;
  } catch {
    const left = await fetchEventById(loose.id).catch(() => undefined);
    if (left === null) return null;
    return left
      ? "Lo deshice a medias: la fecha volvió a la serie, pero no pude borrar la que moviste. Quedaron las dos."
      : "La fecha volvió a la serie, pero no sé si pude borrar la que moviste. Fijate en la agenda.";
  }
}
