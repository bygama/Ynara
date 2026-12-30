"use client";

import { QueryClientContext } from "@tanstack/react-query";
import { ApiError, api } from "@ynara/core/api";
import { repeatLabel, repeatUntil } from "@ynara/core/features/reminders";
import type { Action } from "@ynara/shared-schemas";
import { useContext, useId, useState } from "react";
import { eventHref, memoryHref, taskHref } from "@/components/frame/links";
import { Button, ButtonLink } from "@/components/kit/Button";
import { KitIcon, type KitIconName } from "@/components/kit/KitIcon";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { actionWrote, isReadOnlyTool } from "../turnEffects";
import { refreshAfter } from "../turnRefresh";
import { ReminderPushNote } from "./ReminderPushNote";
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
 * Un dato, una vez (skill ynara-interfaz §2): si la respuesta ya nombra lo que
 * tocó la acción («Listo, "Comprar leche" quedó para mañana»), la fila dice solo
 * qué pasó («Anotado en tus pendientes: jue 10 dic, 09:00.»), sin repetir el
 * título pero con el día: la fila cuenta lo que hizo la tool, y el texto del
 * modelo puede equivocarse de día. Un lector de pantalla que llega a «Deshacer»
 * oye igual la frase entera (`aria-describedby`).
 *
 * Una fila por acción (skill ynara-interfaz §8): su estado (el nodo lleno si
 * se hizo, el error si falló) y «Deshacer» solo donde el backend ya sabe
 * deshacer: un evento (`DELETE /v1/events/{id}`), una tarea
 * (`DELETE /v1/tasks/{id}`) o un recordatorio (`DELETE /v1/reminders/{id}`)
 * que la tool creó y devolvió con su `id`, si ninguna respuesta posterior lo
 * volvió a tocar (`touchedLater`) y no reemplazó a otro (`replacedAnother`). Una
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

/** Cuándo avisa: «mié 20 may, 15:00», o «todos los días a las 15:00, desde el mié 20 may». */
function reminderWhen(result: Action["result"], fallback: unknown): (string | null)[] {
  const rule = str(result.recurrence);
  const first = new Date(str(result.remind_at) ?? "");
  if (!rule || Number.isNaN(first.getTime())) return [when(fallback)];
  const day = (d: Date) => `el ${DAY_FMT.format(d).replace(",", "")}`;
  const until = repeatUntil(rule);
  const year =
    until && until.getFullYear() !== first.getFullYear() ? ` ${until.getFullYear()}` : "";
  return [
    `${repeatLabel(rule)} a las ${TIME_FMT.format(first)}`,
    `desde ${day(first)}`,
    until && `hasta ${day(until)}${year}`,
  ];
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

/**
 * `brief` es la frase sin datos y `subject` lo que se cita (título, texto):
 * si la respuesta ya nombra `subject`, la fila dice `brief`.
 */
type Said = {
  text: string;
  failed: boolean;
  brief?: string;
  subject?: string | null;
  /** La frase entera cuando `text` es la corta: la oye quien llega a «Deshacer». */
  full?: string;
  /** No se hizo, pero tampoco falló (la memoria en pausa): calmo, sin el rojo del error. */
  still?: boolean;
};

/** Con la memoria en pausa no se guarda nada nuevo (`PausedMemoryTool` del backend). */
const MEMORY_PAUSED: Said = {
  text: "No se guardó: tu memoria está en pausa.",
  failed: false,
  still: true,
};

function isMemoryPaused(result: Action["result"]): boolean {
  const error = result.error;
  return (
    typeof error === "object" && error !== null && "code" in error && error.code === "memory_paused"
  );
}

/** Lo hecho sobre algo con nombre: la frase entera y la corta (sin el título, con el día) para cuando la respuesta ya lo nombra. */
function done(head: string, subject: unknown, ...rest: (string | null)[]): Said {
  return {
    text: sentence(head, quote(subject), ...rest),
    failed: false,
    brief: sentence(head, ...rest),
    subject: str(subject),
  };
}

/** Minúsculas, sin tildes ni espacios de más: «Café  con Carla» y «cafe con carla» se nombran igual. */
function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").toLowerCase();
}

/** Si `spoken` (ya en `plain`) nombra `subject` como palabras enteras: «Mar» no está en «marzo». */
function names(spoken: string, subject: string | null | undefined): boolean {
  if (!subject) return false;
  const escaped = plain(subject).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u").test(spoken);
}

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
      // Un alta que encontró la misma fila devuelve `created: false`: no se agendó nada, y se
      // cita la que está, no la que se pidió.
      if (result.created === false)
        return done("Ya estaba en tu agenda", str(result.title) ?? args.title);
      return done("Agendado", args.title, when(args.start_at ?? args.start, args.all_day === true));
    }
    case "task.create_task": {
      const title = quote(args.title);
      if (failed) return { text: sentence("No se pudo anotar el pendiente", title), failed };
      if (result.created === false)
        return done("Ya estaba en tus pendientes", str(result.title) ?? args.title);
      return done("Anotado en tus pendientes", args.title, when(args.scheduled_at));
    }
    case "reminder.set": {
      // Sin «te aviso»: el aviso llega solo si este dispositivo está suscripto y los
      // recordatorios están prendidos en Vos, y la tarjeta no lo sabe. En la duda, no promete.
      const what = quote(args.text);
      if (failed) return { text: sentence("No se pudo guardar el recordatorio", what), failed };
      if (result.created === false)
        return done("Ya estaba guardado el recordatorio", str(result.text) ?? args.text);
      return done("Recordatorio guardado", args.text, ...reminderWhen(result, args.when));
    }
    case "calendar.update_event": {
      if (failed) return { text: "No se pudo cambiar el evento.", failed };
      if (result.changed === false) return done("Ya estaba así", result.title);
      if (args.start_at == null) return done("Cambiado", result.title);
      return done("Movido", result.title, when(result.start_at, result.all_day === true));
    }
    case "calendar.delete_event": {
      if (failed) return { text: "No se pudo borrar el evento.", failed };
      const row = deletedRow(result);
      return done("Borrado", row.title, when(row.start_at, row.all_day === true));
    }
    case "task.complete_task": {
      if (failed) return { text: "No se pudo actualizar la tarea.", failed };
      const isDone = result.status === "done";
      const head =
        result.changed === false
          ? isDone
            ? "Ya estaba hecha"
            : "Ya estaba pendiente"
          : isDone
            ? "Hecha"
            : "Reabierta";
      return done(head, result.title);
    }
    case "task.delete_task": {
      if (failed) return { text: "No se pudo borrar la tarea.", failed };
      return done("Borrada", deletedRow(result).title);
    }
    case "reminder.update": {
      if (failed) return { text: "No se pudo cambiar el recordatorio.", failed };
      if (result.changed === false) {
        return done("Ya estaba así", result.text);
      }
      if (args.stop_repeating === true) {
        const last = when(result.remind_at);
        return done("Ya no se repite", result.text, last && `última vez ${last}`);
      }
      return done("Recordatorio cambiado", result.text, ...reminderWhen(result, result.remind_at));
    }
    case "reminder.cancel": {
      if (failed) return { text: "No se pudo cancelar el recordatorio.", failed };
      return done("Cancelado", deletedRow(result).text);
    }
    case "memory.add":
    case "memory.write": {
      if (isMemoryPaused(result)) return MEMORY_PAUSED;
      if (failed) return { text: "No se pudo guardar en tu memoria.", failed };
      return done("Guardado en tu memoria", args.content);
    }
    case "memory.update":
      if (isMemoryPaused(result)) return MEMORY_PAUSED;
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
 * Exige `created: true`: `create_event`, `create_task` y `reminder.set` son
 * idempotentes y, si ya existía uno igual, devuelven ese; borrarlo sería borrar
 * el de la persona.
 */
export function undoPathOf(action: Action): string | null {
  const result = action.result;
  if ("error" in result && result.error != null) return null;
  const id = typeof result.id === "string" && result.id.length > 0 ? result.id : null;
  if (id === null || result.status === "not_wired" || result.created !== true) return null;
  if (action.name === "calendar.create_event") return `/v1/events/${encodeURIComponent(id)}`;
  if (action.name === "task.create_task") return `/v1/tasks/${encodeURIComponent(id)}`;
  if (action.name === "reminder.set") return `/v1/reminders/${encodeURIComponent(id)}`;
  return null;
}

/**
 * Si el turno creó esto y borró otra cosa del mismo tipo: pasar una tarea de día (o
 * volver serie un evento) son esos dos pasos. Deshacer solo el alta perdería las dos.
 */
export function replacedAnother(action: Action, turn: readonly Action[]): boolean {
  const [kind] = action.name.split(".");
  return (
    action.result.created === true &&
    turn.some((other) => other.name.startsWith(`${kind}.delete_`) && actionWrote(other))
  );
}

/**
 * Adónde lleva lo que dejó una acción: el evento, el pendiente o el recuerdo.
 * `null` si no cambió nada, si lo borró o si no tiene pantalla propia (un
 * recordatorio). Un recuerdo recién agregado se guarda después del turno, sin
 * `id` todavía: va a Memoria.
 */
export function actionHref(action: Action): string | null {
  if (!actionWrote(action)) return null;
  const id = str(action.result.id);
  switch (action.name) {
    case "calendar.create_event":
    case "calendar.update_event":
      return id && eventHref(id);
    case "task.create_task":
    case "task.complete_task":
      return id && taskHref(id);
    case "memory.update":
      return id && memoryHref(id, "semantic");
    case "memory.add":
    case "memory.write":
      return "/memoria";
    default:
      return null;
  }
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

/** El ícono de la tarjeta de una acción en el diseño nuevo, por la tool que la hizo. */
function actionIcon(name: string): KitIconName {
  if (name.startsWith("calendar.")) return "agenda";
  if (name.startsWith("reminder.")) return "recordatorio";
  if (name.startsWith("memory.")) return "memoria";
  return "check";
}

function ActionRow({
  said,
  undoPath,
  name,
  href = null,
  pushNote = false,
  onNavigate,
}: {
  said: Said;
  undoPath: string | null;
  name: string;
  /** Adónde lleva «Ver» (diseño nuevo), o `null` si no hay adónde. */
  href?: string | null;
  /** Un recordatorio recién guardado: decir si este dispositivo no va a avisar. */
  pushNote?: boolean;
  onNavigate?: (() => void) | undefined;
}) {
  const fullId = useId();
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
    // Lo mismo que refresca la tool al hacerlo: el evento, el pendiente o el recordatorio se fue.
    if (queryClient) refreshAfter(queryClient, [name]);
  };

  // Diseño nuevo: una tarjeta por acción (DESIGN.md §12), con el ícono en el
  // relleno de marca, lo que hizo y «Deshacer»; deshecha, el texto se tacha.
  if (FEATURES.newDesign) {
    const goTo = undone ? null : said.still ? "/tu" : href;
    return (
      <>
        <li
          className={cn(
            "y-chat-act",
            undone && "is-undone",
            said.failed && "is-failed",
            said.still && "is-still",
          )}
        >
          <span
            className={cn("y-chat-act-ico", !said.failed && !said.still && "y-brand-fill")}
            aria-hidden
          >
            <KitIcon name={actionIcon(name)} size={16} />
          </span>
          <span className="y-chat-act-text">{said.text}</span>
          {undoPath !== null || goTo !== null ? (
            <span className="y-chat-act-btns">
              {said.full !== undefined ? (
                <span id={fullId} hidden>
                  {said.full}
                </span>
              ) : null}
              {goTo !== null ? (
                <ButtonLink
                  href={goTo}
                  variant="quiet"
                  size="sm"
                  aria-label={
                    said.still
                      ? "Reactivar la memoria en Vos"
                      : said.subject
                        ? `Ver ${quote(said.subject)}`
                        : undefined
                  }
                  onClick={onNavigate}
                >
                  {said.still ? "Reactivar" : "Ver"}
                </ButtonLink>
              ) : null}
              {undoPath !== null ? (
                <>
                  <output aria-live="polite" className="sr-only">
                    {heard}
                  </output>
                  <Button
                    variant="quiet"
                    size="sm"
                    icon={undo === "idle" ? "deshacer" : undefined}
                    onClick={undone ? undefined : onUndo}
                    aria-disabled={undone || undefined}
                    aria-label={undo === "failed" ? "No se pudo deshacer. Reintentar" : undefined}
                    aria-describedby={said.full !== undefined ? fullId : undefined}
                  >
                    {UNDO_LABEL[undo]}
                  </Button>
                </>
              ) : null}
            </span>
          ) : null}
        </li>
        {/* Sin caché (un test de la fila) no hay cómo leer los avisos del dispositivo. */}
        {pushNote && !undone && queryClient ? <ReminderPushNote onNavigate={onNavigate} /> : null}
      </>
    );
  }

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
          {/* La frase entera, solo para el lector de pantalla: la fila corta no dice qué se deshace. */}
          {said.full !== undefined ? (
            <span id={fullId} hidden>
              {said.full}
            </span>
          ) : null}
          {/* Un solo botón que cambia de texto: el foco se queda donde estaba. */}
          <button
            type="button"
            onClick={undone ? undefined : onUndo}
            aria-disabled={undone || undefined}
            aria-label={undo === "failed" ? "No se pudo deshacer. Reintentar" : undefined}
            aria-describedby={said.full !== undefined ? fullId : undefined}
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
  /** El texto de la respuesta: lo que ya nombra no se repite en la fila. */
  answer?: string;
  /** Es la última respuesta: solo ahí se dice si este dispositivo no va a avisar. */
  latest?: boolean;
  /** Corre al seguir un enlace de una fila (la voz se cierra). */
  onNavigate?: () => void;
};

export function MessageActions({
  actions,
  touchedLater,
  pending = false,
  answer = "",
  latest = false,
  onNavigate,
}: MessageActionsProps) {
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
  // La frase corta va si la respuesta nombra lo que se cita y ninguna otra fila
  // de la lista (corta o entera) diría lo mismo: dos «Anotado en tus pendientes.»
  // no se distinguirían.
  const spoken = plain(answer);
  const named = said.map(({ said: line }) => names(spoken, line.subject));
  const lineOf = (line: Said, i: number): Said => {
    const brief = line.brief;
    if (!named[i] || brief === undefined) return line;
    const clash = said.some(
      ({ said: other }, j) =>
        j !== i && (other.text === brief || (named[j] && other.brief === brief)),
    );
    return clash ? line : { ...line, text: brief, full: line.text };
  };
  return (
    <ul
      aria-label="Acciones que hizo Ynara"
      aria-hidden={pending || undefined}
      inert={pending || undefined}
      className={cn(
        FEATURES.newDesign
          ? "y-chat-acts"
          : "mt-2 flex list-none flex-col divide-y divide-[var(--color-border)]",
        pending && "invisible",
      )}
    >
      {said.map(({ action, said: line }, i) => {
        const id = action.result.id;
        const touched = typeof id === "string" && Boolean(touchedLater?.has(id));
        return (
          <ActionRow
            key={action.id}
            name={action.name}
            said={lineOf(line, i)}
            undoPath={touched || replacedAnother(action, actions) ? null : undoPathOf(action)}
            href={touched ? null : actionHref(action)}
            pushNote={
              latest &&
              !pending &&
              !touched &&
              action.name === "reminder.set" &&
              actionWrote(action)
            }
            onNavigate={onNavigate}
          />
        );
      })}
    </ul>
  );
}
