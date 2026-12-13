import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@ynara/core/api";
import type { AgendaEvent, Recap, ReminderOut, Suggestion, Task } from "@ynara/shared-schemas";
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
  /** `POST /v1/events` responde 500. */
  createDown?: boolean;
};

export function emptyDb(): FakeDb {
  return { tasks: [], events: [], reminders: [], suggestions: [], recap: null };
}

export type Call = { method: string; path: string; body?: unknown };

export function fakeApi(db: FakeDb, calls: Call[]) {
  const path = (p: string) => p.split("?")[0] ?? p;
  return {
    get: async (p: string) => {
      calls.push({ method: "GET", path: p });
      switch (path(p)) {
        case "/v1/tasks":
          return { items: db.tasks, total: db.tasks.length };
        case "/v1/events":
          if (db.eventsGate) await db.eventsGate;
          if (db.eventsDown) throw new ApiError(500, null);
          return { items: db.events, total: db.events.length };
        case "/v1/reminders":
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
      if (path(p) === "/v1/tasks") {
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
      throw new ApiError(404, null);
    },
    patch: async (p: string, body: unknown) => {
      calls.push({ method: "PATCH", path: p, body });
      const id = decodeURIComponent(path(p).split("/").pop() ?? "");
      const list: { id: string }[] = p.startsWith("/v1/reminders")
        ? db.reminders
        : p.startsWith("/v1/tasks")
          ? db.tasks
          : db.events;
      const item = list.find((x) => x.id === id);
      if (!item) throw new ApiError(404, null);
      Object.assign(item, body);
      return item;
    },
    delete: async (p: string) => {
      calls.push({ method: "DELETE", path: p });
      const id = decodeURIComponent(path(p).split("/").pop() ?? "");
      if (p.startsWith("/v1/events")) db.events = db.events.filter((e) => e.id !== id);
      if (p.startsWith("/v1/tasks")) db.tasks = db.tasks.filter((t) => t.id !== id);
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
