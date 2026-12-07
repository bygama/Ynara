import type { Action } from "@ynara/shared-schemas";

/**
 * Lo que hizo Ynara en el turno, en una frase llana por acción, debajo de la
 * respuesta: «Agendado: «Café con Carla», mié 20 may, 15:00.». Se arma solo
 * con lo que ya trae `message.actions` (nombre, `arguments`, `result`); si un
 * dato falta, la frase se acorta, nunca se inventa.
 *
 * Una sola voz, impersonal, como «Listo, agendado mañana 19 hs.»: participio
 * para lo hecho, «No se pudo…» para lo que falló.
 *
 * El `result` (dict del backend) trae `{ error }` si la tool FALLÓ: la frase
 * dice el fallo en vez de afirmar un éxito. Un stub sin efecto (`{ status:
 * "not_wired" }`, el del mock y el del playground) no hizo nada: se dice que
 * eso todavía no se puede, sin verbo de éxito y en tinta suave (no es un
 * error de la persona). Un cambio de memoria que espera confirmación
 * (`confirmation_required`) tampoco hizo nada: no se dice.
 */

const LOCALE = "es-AR";
const DAY_FMT = new Intl.DateTimeFormat(LOCALE, {
  weekday: "short",
  day: "numeric",
  month: "short",
});
const TIME_FMT = new Intl.DateTimeFormat(LOCALE, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
/** Lo que hizo un stub sin efecto: nada. Impersonal y sin verbo de éxito. */
export const NOT_WIRED = "Eso todavía no se puede hacer desde acá.";

/** Lo que se cita del pedido (título, recuerdo) se corta acá para no hacer un párrafo. */
const QUOTE_MAX = 80;

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function quote(value: unknown): string | null {
  const text = str(value);
  if (!text) return null;
  return `«${text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1).trimEnd()}…` : text}»`;
}

/** «mié 20 may, 15:00» en la zona de quien lee; solo el día si es de día completo. */
function when(value: unknown, allDay = false): string | null {
  const iso = str(value);
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const day = DAY_FMT.format(date).replace(",", "");
  return allDay ? day : `${day}, ${TIME_FMT.format(date)}`;
}

/** «Agendado: «X», mié 20 may, 15:00.» — sin las partes que no vinieron. */
function sentence(head: string, ...parts: (string | null)[]): string {
  const rest = parts.filter((p): p is string => p !== null);
  return rest.length > 0 ? `${head}: ${rest.join(", ")}.` : `${head}.`;
}

function count(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

type Said = { text: string; failed: boolean };

/** La frase de una acción, o `null` si no hubo nada hecho que contar. */
export function describeAction(action: Action): Said | null {
  const args = action.arguments;
  const result = action.result;
  const failed = "error" in result && result.error != null;
  if (!failed && result.status === "confirmation_required") return null;
  if (!failed && result.status === "not_wired") return { text: NOT_WIRED, failed: false };

  switch (action.name) {
    case "calendar.create_event": {
      const title = quote(args.title);
      if (failed) return { text: sentence("No se pudo agendar", title), failed };
      const at = when(args.start_at ?? args.start, args.all_day === true);
      return { text: sentence("Agendado", title, at), failed };
    }
    case "task.create_task": {
      const title = quote(args.title);
      if (failed) return { text: sentence("No se pudo anotar el pendiente", title), failed };
      return {
        text: sentence("Anotado en tus pendientes", title, when(args.scheduled_at)),
        failed,
      };
    }
    case "reminder.set": {
      // Sin «te aviso»: hoy el envío de recordatorios no llega a ningún lado.
      const what = quote(args.text);
      if (failed) return { text: sentence("No se pudo guardar el recordatorio", what), failed };
      return { text: sentence("Recordatorio guardado", what, when(args.when)), failed };
    }
    case "memory.add":
    case "memory.write": {
      if (failed) return { text: "No se pudo guardar en tu memoria.", failed };
      return { text: sentence("Guardado en tu memoria", quote(args.content)), failed };
    }
    case "memory.update":
      return failed
        ? { text: "No se pudo actualizar el recuerdo.", failed }
        : { text: "Recuerdo actualizado.", failed };
    case "memory.delete":
      return failed
        ? { text: "No se pudo borrar el recuerdo.", failed }
        : { text: "Recuerdo borrado.", failed };
    case "memory.search": {
      if (failed) return { text: "No se pudo consultar tu memoria.", failed };
      const n = count(result.results);
      if (n === null) return { text: "Memoria consultada.", failed };
      if (n === 0) return { text: "Memoria consultada: sin recuerdos sobre eso.", failed };
      return {
        text: `Memoria consultada: ${n} ${n === 1 ? "recuerdo" : "recuerdos"}.`,
        failed,
      };
    }
    case "calendar.list_events":
      return failed
        ? { text: "No se pudo revisar tu agenda.", failed }
        : { text: "Agenda revisada.", failed };
    case "task.list_tasks":
      return failed
        ? { text: "No se pudieron revisar tus pendientes.", failed }
        : { text: "Pendientes revisados.", failed };
    case "reminder.list":
      return failed
        ? { text: "No se pudieron revisar tus recordatorios.", failed }
        : { text: "Recordatorios revisados.", failed };
    default:
      return failed
        ? { text: "No se pudo completar la acción.", failed }
        : { text: "Listo.", failed };
  }
}

export function MessageActions({ actions }: { actions: Action[] }) {
  // Dos stubs sin efecto en el mismo turno dirían dos veces lo mismo: una frase
  // repetida se dice una sola vez.
  const seen = new Set<string>();
  const said = actions
    .map((action) => ({ id: action.id, said: describeAction(action) }))
    .filter((item): item is { id: string; said: Said } => {
      if (item.said === null || seen.has(item.said.text)) return false;
      seen.add(item.said.text);
      return true;
    });
  if (said.length === 0) return null;
  return (
    <ul aria-label="Acciones que hizo Ynara" className="mt-2 flex list-none flex-col gap-1">
      {said.map(({ id, said: { text, failed } }) => (
        <li
          key={id}
          className={
            failed
              ? "min-w-0 break-words text-body-sm text-pretty text-[var(--color-error)]"
              : "min-w-0 break-words text-body-sm text-pretty text-[var(--color-ink-soft)]"
          }
        >
          {text}
        </li>
      ))}
    </ul>
  );
}
