import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@ynara/core/api";
import { withOrder } from "@ynara/core/features/today";
import type {
  AgendaEvent,
  OccurrenceMove,
  Recap,
  ReminderCreate,
  ReminderOut,
  Suggestion,
  Task,
} from "@ynara/shared-schemas";
import { type ReactNode, useState } from "react";
import { ToastProvider } from "@/components/kit/ToastStack";

/**
 * Banco de pruebas de Hoy y Agenda (diseño nuevo): un backend falso en memoria para
 * `api` de `@ynara/core` (lo que la pantalla pide y manda) y el envoltorio con
 * `QueryClient` y avisos. Solo para tests.
 */
export type FakeDb = {
  tasks: Task[];
  events: AgendaEvent[];
  reminders: ReminderOut[];
  suggestions: Suggestion[];
  recap: Recap | null;
  /** `GET /v1/events` responde 500 (la agenda no llega). */
  eventsDown?: boolean;
  /** Si está, `GET /v1/events` espera a que se resuelva (una semana que tarda en llegar). */
  eventsGate?: Promise<void>;
  /** `GET /v1/events/:id` responde 500 (el enlace no se pudo abrir). */
  eventDown?: boolean;
  /** `GET /v1/events/:id` se corta por la red. */
  eventLost?: boolean;
  /** `GET /v1/reminders` responde 500. */
  remindersDown?: boolean;
  /** Corre antes de guardar un pendiente nuevo: puede esperar o fallar. */
  onAddTask?: (title: string) => Promise<void>;
  /** Los `PATCH` de pendientes responden 500. */
  tasksDown?: boolean;
  /** `POST /v1/tasks/reorder` responde 500. */
  reorderDown?: boolean;
  /** Como `eventsGate`, para la lista de recordatorios. */
  remindersGate?: Promise<void>;
  /** El id de la fila que deja «Hecho» sobre una serie (el backend corre la serie al otro día). */
  closeSeries?: string;
  /** `POST /v1/events` responde 500. */
  createDown?: boolean;
  /** `POST /v1/events` espera a que se resuelva (un alta lenta). */
  createGate?: Promise<void>;
  /** Los `DELETE` responden 500. */
  deleteDown?: boolean;
  /** Mover una sola fecha falla con este error. */
  moveFails?: ApiError;
  /** Mover una sola fecha espera a que se resuelva. */
  moveGate?: Promise<void>;
  /**
   * Los próximos cambios de un evento que se guardan pero quedan sin respuesta (se cortó la
   * red): se saca uno por pedido.
   */
  lost?: ("PATCH" | "DELETE" | "MOVE")[];
  /** `PATCH /v1/events/:id` responde 500. */
  patchDown?: boolean;
  /** `PATCH /v1/events/:id` espera a que se resuelva (un guardado lento). */
  patchGate?: Promise<void>;
};

export function emptyDb(): FakeDb {
  return { tasks: [], events: [], reminders: [], suggestions: [], recap: null };
}

export type Call = { method: string; path: string; body?: unknown };

export function fakeApi(db: FakeDb, calls: Call[]) {
  /** Corta la red después de guardar, si el que sigue es de esos. */
  const answer = (kind: "PATCH" | "DELETE" | "MOVE") => {
    if (db.lost?.[0] !== kind) return;
    db.lost.shift();
    throw new TypeError("Failed to fetch");
  };
  const path = (p: string) => p.split("?")[0] ?? p;
  return {
    get: async (p: string) => {
      calls.push({ method: "GET", path: p });
      const eventId = path(p).match(/^\/v1\/events\/(.+)$/)?.[1];
      if (eventId) {
        if (db.eventDown) throw new ApiError(500, null);
        if (db.eventLost) throw new TypeError("Failed to fetch");
        const event = db.events.find((e) => e.id === decodeURIComponent(eventId));
        if (!event) throw new ApiError(404, null);
        return event;
      }
      switch (path(p)) {
        case "/v1/tasks":
          return { items: db.tasks, total: db.tasks.length };
        case "/v1/events":
          if (db.eventsGate) await db.eventsGate;
          if (db.eventsDown) throw new ApiError(500, null);
          return { items: db.events, total: db.events.length };
        case "/v1/reminders":
          if (db.remindersGate) await db.remindersGate;
          if (db.remindersDown) throw new ApiError(500, null);
          return { items: db.reminders, total: db.reminders.length };
        case "/v1/suggestions":
          return { items: db.suggestions };
        case "/v1/recap":
          if (!db.recap) throw new ApiError(404, null);
          return db.recap;
        default:
          throw new ApiError(404, null);
      }
    },
    post: async (p: string, body: unknown) => {
      calls.push({ method: "POST", path: p, body });
      const id = crypto.randomUUID();
      if (path(p) === "/v1/tasks/reorder") {
        if (db.reorderDown) throw new ApiError(500, null);
        const { ids } = body as { ids: string[] };
        db.tasks = withOrder(db.tasks, ids);
        return undefined;
      }
      if (path(p) === "/v1/reminders") {
        const r: ReminderOut = { id, status: "pending", ...(body as ReminderCreate) };
        db.reminders = [...db.reminders, r];
        return r;
      }
      if (path(p) === "/v1/tasks") {
        await db.onAddTask?.((body as { title: string }).title);
        const t: Task = {
          id,
          status: "pending",
          scheduled_at: null,
          duration_min: null,
          mode: null,
          priority: "normal",
          ...(body as Partial<Task>),
        } as Task;
        db.tasks.push(t);
        return t;
      }
      if (path(p) === "/v1/events") {
        if (db.createGate) await db.createGate;
        if (db.createDown) throw new ApiError(500, null);
        const e = {
          id,
          status: "confirmed",
          location: null,
          mode: null,
          ...(body as Partial<AgendaEvent>),
        } as AgendaEvent;
        db.events.push(e);
        return e;
      }
      const seriesId = path(p).match(/^\/v1\/events\/(.+)\/occurrences\/move$/)?.[1];
      if (seriesId) {
        if (db.moveGate) await db.moveGate;
        if (db.moveFails) throw db.moveFails;
        const series = db.events.find((e) => e.id === seriesId);
        if (!series) throw new ApiError(404, null);
        const { occurrence_start, start_at, duration_min } = body as OccurrenceMove;
        const skipped = `EXDATE:${occurrence_start.replace(/[-:]|\.\d+/g, "")}`;
        series.recurrence = [...(series.recurrence ?? []), skipped];
        const event: AgendaEvent = {
          ...series,
          id,
          start_at,
          duration_min: duration_min ?? series.duration_min,
          recurrence: null,
        };
        db.events = [...db.events, event];
        answer("MOVE");
        return { series: { ...series }, event };
      }
      const postponed = path(p).match(/^\/v1\/reminders\/(.+)\/postpone$/)?.[1];
      const reminder = db.reminders.find((r) => r.id === postponed);
      if (reminder) {
        const { remind_at } = body as { remind_at: string };
        const status = Date.parse(remind_at) > Date.now() ? "pending" : "sent";
        const moved: ReminderOut = { ...reminder, remind_at, status };
        if (!reminder.recurrence) return Object.assign(reminder, moved);
        Object.assign(moved, {
          id: db.closeSeries ?? id,
          recurrence: null,
          series_id: reminder.id,
        });
        db.reminders = [...db.reminders, moved];
        const next = new Date(reminder.remind_at);
        next.setDate(next.getDate() + 1);
        reminder.remind_at = next.toISOString();
        return moved;
      }
      throw new ApiError(404, null);
    },
    patch: async (p: string, body: unknown) => {
      calls.push({ method: "PATCH", path: p, body });
      if (db.patchGate) await db.patchGate;
      if (db.patchDown && p.startsWith("/v1/events")) throw new ApiError(500, null);
      if (db.tasksDown && p.startsWith("/v1/tasks")) throw new ApiError(500, null);
      const id = decodeURIComponent(path(p).split("/").pop() ?? "");
      const list: { id: string }[] = p.startsWith("/v1/reminders")
        ? db.reminders
        : p.startsWith("/v1/tasks")
          ? db.tasks
          : db.events;
      const item = list.find((x) => x.id === id);
      if (!item) throw new ApiError(404, null);
      const series = db.reminders.find((r) => r.id === id && r.recurrence);
      const day = (body as { occurrence_at?: string }).occurrence_at;
      if (series && day && Date.parse(day) !== Date.parse(series.remind_at)) {
        throw new ApiError(404, null);
      }
      if (series && db.closeSeries && (body as Partial<ReminderOut>).status === "done") {
        const day: ReminderOut = {
          ...series,
          id: db.closeSeries,
          status: "done",
          recurrence: null,
          series_id: series.id,
        };
        db.reminders = [...db.reminders, day];
        const next = new Date(series.remind_at);
        next.setDate(next.getDate() + 1);
        series.remind_at = next.toISOString();
        return day;
      }
      Object.assign(item, body);
      answer("PATCH");
      return item;
    },
    delete: async (p: string) => {
      calls.push({ method: "DELETE", path: p });
      if (db.deleteDown) throw new ApiError(500, null);
      const id = decodeURIComponent(path(p).split("/").pop() ?? "");
      if (p.startsWith("/v1/events")) db.events = db.events.filter((e) => e.id !== id);
      if (p.startsWith("/v1/reminders")) {
        db.reminders = db.reminders.filter((r) => r.id !== id && r.series_id !== id);
      }
      if (p.startsWith("/v1/tasks")) db.tasks = db.tasks.filter((t) => t.id !== id);
      answer("DELETE");
    },
  };
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
