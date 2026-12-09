"use client";

import { QueryClientContext } from "@tanstack/react-query";
import { ApiError, api } from "@ynara/core/api";
import { qk } from "@ynara/core/query-keys";
import type { Action } from "@ynara/shared-schemas";
import { useContext, useState } from "react";
import { cn } from "@/lib/cn";
import { isReadOnlyTool } from "../turnEffects";
import { TEXT_ACTION } from "./textAction";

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
 *
 * Lo que solo miró no tiene fila: lo cuenta el registro del turno.
 *
 * Una fila por acción (skill ynara-interfaz §8): su estado (el nodo lleno si
 * se hizo, el error si falló) y «Deshacer» solo donde el backend ya sabe
 * deshacer: un evento (`DELETE /v1/events/{id}`) o un recordatorio
 * (`DELETE /v1/reminders/{id}`) que la tool creó y devolvió con su `id`, si
 * ninguna respuesta posterior lo volvió a tocar (`touchedLater`). Una
 * acción fallida no ofrece reintentar: no hay un camino para volver a correr
 * una tool fuera del turno.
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

/** La fila que borró una tool (`{ deleted: {...} }`), o un objeto vacío. */
function deletedRow(result: Action["result"]): Record<string, unknown> {
  const row = result.deleted;
  return typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
}

type Said = { text: string; failed: boolean };

/** La frase de una acción, o `null` si no hubo nada hecho que contar. */
export function describeAction(action: Action): Said | null {
  const args = action.arguments;
  const result = action.result;
  const failed = "error" in result && result.error != null;
  if (!failed && result.status === "confirmation_required") return null;
  if (!failed && result.status === "not_wired") return { text: NOT_WIRED, failed: false };
  // Lo que solo miró (la agenda, los pendientes, la memoria) ya lo dice el
  // registro del turno («Miró tu agenda»): una fila lo diría dos veces.
  if (isReadOnlyTool(action.name)) return null;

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
    case "calendar.update_event": {
      if (failed) return { text: "No se pudo cambiar el evento.", failed };
      const title = quote(result.title);
      if (result.changed === false) return { text: sentence("Ya estaba así", title), failed };
      if (args.start_at == null) return { text: sentence("Cambiado", title), failed };
      return {
        text: sentence("Movido", title, when(result.start_at, result.all_day === true)),
        failed,
      };
    }
    case "calendar.delete_event": {
      if (failed) return { text: "No se pudo borrar el evento.", failed };
      const row = deletedRow(result);
      return {
        text: sentence("Borrado", quote(row.title), when(row.start_at, row.all_day === true)),
        failed,
      };
    }
    case "task.complete_task": {
      if (failed) return { text: "No se pudo actualizar la tarea.", failed };
      const done = result.status === "done";
      const head =
        result.changed === false
          ? done
            ? "Ya estaba hecha"
            : "Ya estaba pendiente"
          : done
            ? "Hecha"
            : "Reabierta";
      return { text: sentence(head, quote(result.title)), failed };
    }
    case "reminder.update": {
      if (failed) return { text: "No se pudo cambiar el recordatorio.", failed };
      if (result.changed === false) {
        return { text: sentence("Ya estaba así", quote(result.text)), failed };
      }
      return {
        text: sentence("Recordatorio cambiado", quote(result.text), when(result.remind_at)),
        failed,
      };
    }
    case "reminder.cancel": {
      if (failed) return { text: "No se pudo cancelar el recordatorio.", failed };
      return { text: sentence("Cancelado", quote(deletedRow(result).text)), failed };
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
    default:
      return failed
        ? { text: "No se pudo completar la acción.", failed }
        : { text: "Listo.", failed };
  }
}

/**
 * Lo que borra lo que hizo una acción, o `null` si no se puede deshacer: solo
 * lo creado por una tool que respondió con su `id` y hay un `DELETE` para él.
 * Exige `created: true`: `create_event` y `reminder.set` son idempotentes y, si
 * ya existía uno igual, devuelven ese; borrarlo sería borrar el de la persona.
 */
export function undoPathOf(action: Action): string | null {
  const result = action.result;
  if ("error" in result && result.error != null) return null;
  const id = typeof result.id === "string" && result.id.length > 0 ? result.id : null;
  if (id === null || result.status === "not_wired" || result.created !== true) return null;
  if (action.name === "calendar.create_event") return `/v1/events/${encodeURIComponent(id)}`;
  if (action.name === "reminder.set") return `/v1/reminders/${encodeURIComponent(id)}`;
  return null;
}

/**
 * `gone`: el borrado respondió 404, lo creado ya no estaba (se movió y se borró
 * en un turno posterior, u otra sesión lo borró). No se deshizo nada.
 */
type UndoState = "idle" | "undone" | "gone" | "failed";

/** Lo que dice el botón de la fila en cada estado de deshacer. */
const UNDO_LABEL: Record<UndoState, string> = {
  idle: "Deshacer",
  undone: "Deshecho.",
  gone: "Ya no existe.",
  failed: "Reintentar",
};

/** Lo que oye el lector de pantalla cuando el borrado responde. */
const UNDO_HEARD: Record<UndoState, string> = {
  idle: "",
  undone: "Deshecho.",
  gone: "Ya no existe.",
  failed: "No se pudo deshacer.",
};

function ActionRow({ said, undoPath }: { said: Said; undoPath: string | null }) {
  const [undo, setUndo] = useState<UndoState>("idle");
  // Lo que dice la región viva: recién con la respuesta del borrado, así el
  // lector no oye un «Deshecho.» optimista que después se desdice.
  const [heard, setHeard] = useState("");
  // Sin `useQueryClient`: fuera de un provider (un test de la fila) no hay
  // caché que refrescar, y eso no es un error.
  const queryClient = useContext(QueryClientContext);
  // Deshecho o ya no estaba: no hay más que hacer y el nodo queda hueco.
  const undone = undo === "undone" || undo === "gone";

  const onUndo = async () => {
    if (undoPath === null) return;
    // Optimista a la vista: la fila dice «Deshecho» al tocar, y cambia si el
    // borrado falla o ya no estaba.
    setUndo("undone");
    setHeard("");
    let settled: UndoState = "undone";
    try {
      await api.delete<void>(undoPath);
    } catch (error) {
      // Ya no estaba: se dice eso, no que se deshizo.
      settled = error instanceof ApiError && error.status === 404 ? "gone" : "failed";
    }
    setUndo(settled);
    setHeard(UNDO_HEARD[settled]);
    if (settled === "failed") return;
    if (undoPath.startsWith("/v1/events/"))
      void queryClient?.invalidateQueries({ queryKey: qk.agenda.all() });
  };

  return (
    <li className="flex min-h-11 min-w-0 items-center gap-2 py-1 [@media(pointer:fine)]:min-h-8">
      {/* El estado: lleno si se hizo, en el color del error si falló, hueco si se deshizo. */}
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-[var(--radius-pill)] border transition-colors duration-[var(--duration-fast)]",
          said.failed
            ? "border-[var(--color-error)] bg-[var(--color-error)]"
            : undone
              ? "border-[var(--color-ink-soft)] bg-transparent"
              : "border-[var(--color-ink-soft)] bg-[var(--color-ink-soft)]",
        )}
      />
      <span
        className={cn(
          "min-w-0 flex-1 break-words text-body-sm text-pretty",
          said.failed ? "text-[var(--color-error)]" : "text-[var(--color-ink-soft)]",
        )}
      >
        {said.text}
      </span>
      {undoPath !== null ? (
        // La región viva dice el resultado cuando llega; el botón queda en su
        // lugar, así nada de la fila se corre.
        <span className="-mr-2 inline-flex shrink-0">
          <output aria-live="polite" className="sr-only">
            {heard}
          </output>
          {/* Un solo botón que cambia de texto: el foco se queda donde estaba. */}
          <button
            type="button"
            onClick={undone ? undefined : onUndo}
            aria-disabled={undone || undefined}
            aria-label={undo === "failed" ? "No se pudo deshacer. Reintentar" : undefined}
            className={cn(
              TEXT_ACTION,
              undone && "cursor-default hover:text-[var(--color-ink-soft)] active:scale-100",
              undo === "failed" && "text-[var(--color-error)]",
            )}
          >
            {UNDO_LABEL[undo]}
          </button>
        </span>
      ) : null}
    </li>
  );
}

type MessageActionsProps = {
  actions: Action[];
  /**
   * Los ids que tocó una respuesta posterior de la conversación: lo creado se
   * movió o se borró después, y su «Deshacer» ya no deshace solo lo de esta fila.
   */
  touchedLater?: ReadonlySet<string> | undefined;
  /**
   * El turno sigue revelándose: la lista ya ocupa su lugar pero no se ve ni se
   * alcanza, así al terminar el pie no se corre (como `AnswerFooter`).
   */
  pending?: boolean;
};

export function MessageActions({ actions, touchedLater, pending = false }: MessageActionsProps) {
  // Dos stubs sin efecto en el mismo turno dirían dos veces lo mismo: una frase
  // repetida se dice una sola vez.
  const seen = new Set<string>();
  const said = actions
    .map((action) => ({ action, said: describeAction(action) }))
    .filter((item): item is { action: Action; said: Said } => {
      if (item.said === null || seen.has(item.said.text)) return false;
      seen.add(item.said.text);
      return true;
    });
  if (said.length === 0) return null;
  return (
    <ul
      aria-label="Acciones que hizo Ynara"
      aria-hidden={pending || undefined}
      inert={pending || undefined}
      className={cn(
        "mt-2 flex list-none flex-col divide-y divide-[var(--color-border)]",
        pending && "invisible",
      )}
    >
      {said.map(({ action, said: line }) => (
        <ActionRow
          key={action.id}
          said={line}
          undoPath={
            typeof action.result.id === "string" && touchedLater?.has(action.result.id)
              ? null
              : undoPathOf(action)
          }
        />
      ))}
    </ul>
  );
}
