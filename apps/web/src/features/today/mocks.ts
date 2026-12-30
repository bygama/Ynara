import { withOrder } from "@ynara/core/features/today";
import {
  type ApiErrorBody,
  type Recap,
  ReminderCreateSchema,
  type ReminderOut,
  ReminderPatchSchema,
  ReminderPostponeSchema,
  type Suggestion,
  type SuggestionsResponse,
  type Task,
  TaskCreateSchema,
  TaskReorderSchema,
  type TasksResponse,
  TaskUpdateSchema,
} from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { env } from "@/lib/env";

/**
 * Handlers MSW del dashboard **Hoy** (build-plan Fase E) — **PROVISIONALES**:
 * el backend de tareas todavía no existe (track backend: `Task` model + CRUD,
 * gate regla #1). La UI se construye contra estos handlers tipados con los Zod
 * de `@ynara/shared-schemas`; cuando el endpoint real exista, se apaga el
 * handler y la UI queda sin tocar.
 *
 * El store es **mutable y cacheado** (como el de memoria) para que el toggle de
 * una prioridad persista durante la sesión: marcás una tarea hecha y al volver
 * a Hoy sigue hecha.
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

function errorResponse(body: ApiErrorBody, status: number) {
  return HttpResponse.json(body, { status });
}

/** UUIDs estables de las prioridades demo (para que el toggle matchee por id). */
const TASK_IDS = {
  mail: "0193c001-0000-4000-8000-000000000001",
  llamada: "0193c001-0000-4000-8000-000000000002",
  briefs: "0193c001-0000-4000-8000-000000000003",
} as const;

/** Hoy a una hora puntual, como ISO (UTC). El display lo re-localiza el front. */
function atToday(now: Date, hour: number, minute: number): string {
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

/**
 * Prioridades demo, fechadas relativo a `now` para que el header y las metas se
 * vean vivas. Espeja el wireframe 06: una hecha temprano + dos pendientes.
 */
export function buildTasks(now: Date): Task[] {
  return [
    {
      id: TASK_IDS.mail,
      title: "Responder mail de Takeshi",
      status: "done",
      scheduled_at: atToday(now, 9, 15),
      duration_min: null,
      completed_at: atToday(now, 9, 40),
    },
    {
      id: TASK_IDS.llamada,
      title: "Llamada con equipo de diseño",
      status: "pending",
      scheduled_at: atToday(now, 14, 0),
      duration_min: 45,
    },
    {
      id: TASK_IDS.briefs,
      title: "Revisar briefs de la semana",
      status: "pending",
      scheduled_at: atToday(now, 16, 30),
      duration_min: 30,
    },
  ];
}

let store: Task[] | null = null;

/** Store mutable cacheado: seedea una sola vez y persiste toggles y borrados en la sesión. */
function getStore(): Task[] {
  if (!store) store = buildTasks(new Date());
  return store;
}

/** UUIDs estables de las sugerencias demo. */
const SUGGESTION_IDS = {
  preparar: "0193c002-0000-4000-8000-000000000001",
  productividad: "0193c002-0000-4000-8000-000000000002",
  estudio: "0193c002-0000-4000-8000-000000000003",
} as const;

/**
 * Sugerencias demo, con la forma de las del backend (`services/today.py`,
 * `build_suggestions`): primero «Preparate para X» por un pendiente con horario
 * (`mode: null`) y, de relleno, el consejo de cada modo elegido en la bienvenida
 * (con su modo). El front las distingue por eso: solo la primera bloquea un rato.
 * Read-only, así que no necesitan store mutable.
 */
export function buildSuggestions(): Suggestion[] {
  return [
    {
      id: SUGGESTION_IDS.preparar,
      title: "Preparate para Revisar briefs de la semana",
      why: "Es una de tus próximas prioridades agendadas.",
      mode: null,
    },
    {
      id: SUGGESTION_IDS.productividad,
      title: "Armá la lista de hoy",
      why: "Lo elegiste para agendar, recordar y ejecutar.",
      mode: "productividad",
    },
    {
      id: SUGGESTION_IDS.estudio,
      title: "Repasá lo que estás estudiando",
      why: "Lo elegiste para que te explique y te acompañe a estudiar.",
      mode: "estudio",
    },
  ];
}

let suggestionsStore: Suggestion[] | null = null;

function getSuggestions(): Suggestion[] {
  if (!suggestionsStore) suggestionsStore = buildSuggestions();
  return suggestionsStore;
}

/**
 * Recap del día (wireframe 15). `pending: true` = el día no se cerró todavía
 * (por eso aparece el CTA en Hoy), pero Ynara ya tiene un borrador: el
 * `headline` y los `highlights` de hoy, con las frases del backend (`build_recap`). Cerrarlo de verdad (y
 * regenerarlo con el LLM) es la Fase H2 / backend.
 */
function buildRecap(now: Date): Recap {
  return {
    pending: true,
    date: now.toISOString(),
    headline: "Buen avance, con algo que queda para después.",
    highlights: [
      "Cerraste: Responder mail de Takeshi",
      "Tuviste: Clase de Sistemas",
      "Más tarde: Gimnasio, 21:00",
      "Te quedan 2 pendientes",
    ],
  };
}

/** 422 con el primer problema de validación, como el backend. */
function validation(issues: ReadonlyArray<{ message: string; path: PropertyKey[] }>) {
  const first = issues[0];
  return errorResponse(
    {
      error: "validation",
      detail: first?.message ?? "body inválido",
      field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
    },
    422,
  );
}

/**
 * Recordatorios de ejemplo: dos para hoy, uno para mañana y uno ya cerrado cuya
 * hora pasó (deshacerlo devuelve `sent`, como el backend).
 */
function buildReminders(now: Date): ReminderOut[] {
  const at = (hours: number) => new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
  return [
    {
      id: "0193f040-0000-7000-8000-000000000001",
      text: "Llamar a Sofi por el cumple",
      remind_at: at(2),
      status: "pending",
    },
    {
      id: "0193f040-0000-7000-8000-000000000002",
      text: "Sacar turno con el dentista",
      remind_at: at(5),
      status: "pending",
    },
    {
      id: "0193f040-0000-7000-8000-000000000003",
      text: "Mandar el capítulo 3 a la profesora Ruiz",
      remind_at: at(26),
      status: "pending",
    },
    {
      id: "0193f040-0000-7000-8000-000000000004",
      text: "Regar las plantas",
      remind_at: at(-3),
      status: "done",
    },
  ];
}

let remindersStore: ReminderOut[] | null = null;
function getReminders(): ReminderOut[] {
  if (!remindersStore) remindersStore = buildReminders(new Date());
  return remindersStore;
}

/** Vuelve los datos de Hoy al estado inicial (tests que no dependen del orden). */
export function resetTodayMocks(): void {
  store = null;
  suggestionsStore = null;
  remindersStore = null;
}

/** La página pedida, como el backend: `limit` de 1 a 200 (default 100), `offset` ≥ 0; si no, 422. */
function readPage(request: Request): (<T>(all: T[]) => T[]) | Response {
  const params = new URL(request.url).searchParams;
  const limit = Number(params.get("limit") ?? 100);
  const offset = Number(params.get("offset") ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return errorResponse(
      { error: "validation", detail: "limit fuera de rango", field: "limit" },
      422,
    );
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return errorResponse(
      { error: "validation", detail: "offset fuera de rango", field: "offset" },
      422,
    );
  }
  return (all) => all.slice(offset, offset + limit);
}

export const todayHandlers = [
  // POST /v1/tasks — «Sumar un pendiente». 201 con el Task (sin la clave `created`).
  http.post(apiUrl("/v1/tasks"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = TaskCreateSchema.safeParse(json);
    if (!parsed.success) return validation(parsed.error.issues);
    const created: Task = {
      id: crypto.randomUUID(),
      title: parsed.data.title,
      status: "pending",
      scheduled_at: parsed.data.scheduled_at ?? null,
      duration_min: parsed.data.duration_min ?? null,
      mode: parsed.data.mode ?? null,
      priority: parsed.data.priority ?? "normal",
    };
    getStore().push(created);
    return HttpResponse.json(created, { status: 201 });
  }),

  // GET /v1/tasks — los pendientes y después las hechas, la última completada primero (las
  // que no tienen fecha, al final), paginados como los recordatorios.
  http.get(apiUrl("/v1/tasks"), ({ request }) => {
    const page = readPage(request);
    if (page instanceof Response) return page;
    const tasks = getStore();
    const doneAt = (t: Task) => (t.completed_at ? Date.parse(t.completed_at) : 0);
    const items = [
      ...tasks.filter((t) => t.status === "pending"),
      ...tasks.filter((t) => t.status === "done").sort((a, b) => doneAt(b) - doneAt(a)),
    ];
    const body: TasksResponse = { items: page(items), total: items.length };
    return HttpResponse.json(body);
  }),

  // POST /v1/tasks/reorder — el orden a mano. Una que no está es un 404 y no cambia nada.
  http.post(apiUrl("/v1/tasks/reorder"), async ({ request }) => {
    const parsed = TaskReorderSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validation(parsed.error.issues);
    const tasks = getStore();
    if (!parsed.data.ids.every((id) => tasks.some((t) => t.id === id))) {
      return errorResponse({ error: "not_found", detail: "tarea inexistente" }, 404);
    }
    store = withOrder(tasks, parsed.data.ids);
    return new HttpResponse(null, { status: 204 });
  }),

  // PATCH /v1/tasks/:id — cambio parcial (el toggle de estado es el caso `{ status }`).
  // Solo se aplica lo que viene; `null` limpia `scheduled_at` y `mode`.
  http.patch(apiUrl("/v1/tasks/:id"), async ({ params, request }) => {
    const json = await request.json().catch(() => null);
    const parsed = TaskUpdateSchema.safeParse(json);
    if (!parsed.success) return validation(parsed.error.issues);
    const task = getStore().find((t) => t.id === params.id);
    if (!task) {
      return errorResponse({ error: "not_found", detail: "tarea inexistente" }, 404);
    }
    // Como el backend: se fecha al completarla, se limpia al destildarla y repetir `done` no
    // mueve la fecha.
    if (parsed.data.status === "pending") task.completed_at = null;
    else if (parsed.data.status === "done" && task.status !== "done") {
      task.completed_at = new Date().toISOString();
    }
    for (const [key, value] of Object.entries(parsed.data)) {
      if (value !== undefined) Object.assign(task, { [key]: value });
    }
    return HttpResponse.json(task);
  }),

  // DELETE /v1/tasks/:id — borrar una prioridad.
  http.delete(apiUrl("/v1/tasks/:id"), ({ params }) => {
    const tasks = getStore();
    const index = tasks.findIndex((t) => t.id === params.id);
    if (index === -1) {
      return errorResponse({ error: "not_found", detail: "tarea inexistente" }, 404);
    }
    tasks.splice(index, 1);
    return new HttpResponse(null, { status: 204 });
  }),

  // GET /v1/reminders — los recordatorios, por `remind_at` ascendente, paginados
  // como el backend. `total` es el conteo completo.
  http.get(apiUrl("/v1/reminders"), ({ request }) => {
    const page = readPage(request);
    if (page instanceof Response) return page;
    const all = [...getReminders()].sort((a, b) => a.remind_at.localeCompare(b.remind_at));
    return HttpResponse.json({ items: page(all), total: all.length });
  }),

  // POST /v1/reminders — alta a mano. No corre `remind_at` a la próxima fecha de la regla.
  http.post(apiUrl("/v1/reminders"), async ({ request }) => {
    const parsed = ReminderCreateSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validation(parsed.error.issues);
    const { text, remind_at, recurrence } = parsed.data;
    const reminder: ReminderOut = {
      id: crypto.randomUUID(),
      text,
      remind_at,
      status: "pending",
      recurrence: recurrence ?? null,
      series_id: null,
    };
    getReminders().push(reminder);
    return HttpResponse.json(reminder, { status: 201 });
  }),

  // PATCH /v1/reminders/:id — cerrarlo (`done`) o deshacer (`pending`). `sent` es
  // solo del scheduler: 422, como el backend.
  http.patch(apiUrl("/v1/reminders/:id"), async ({ params, request }) => {
    const json = await request.json().catch(() => null);
    const parsed = ReminderPatchSchema.safeParse(json);
    if (!parsed.success) return validation(parsed.error.issues);
    const reminder = getReminders().find((r) => r.id === params.id);
    if (!reminder) {
      return errorResponse({ error: "not_found", detail: "recordatorio no encontrado" }, 404);
    }
    const { occurrence_at: _day, ...changes } = parsed.data;
    // Como el backend (`services/reminders.py`): deshacer un `done` cuya hora ya pasó
    // (la nueva, si viene en el mismo cambio) lo deja en `sent`, no en `pending`,
    // para que el scheduler no lo despache de nuevo.
    const remindAt = changes.remind_at ?? reminder.remind_at;
    if (
      changes.status === "pending" &&
      reminder.status === "done" &&
      Date.parse(remindAt) <= Date.now()
    ) {
      Object.assign(reminder, { ...changes, status: "sent" });
      return HttpResponse.json(reminder);
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value !== undefined) Object.assign(reminder, { [key]: value });
    }
    return HttpResponse.json(reminder);
  }),

  // POST /v1/reminders/:id/postpone — a otra hora. De uno que se repite (en los mocks, todos
  // los días) sale una fila para ese día y la serie pasa al siguiente.
  http.post(apiUrl("/v1/reminders/:id/postpone"), async ({ params, request }) => {
    const parsed = ReminderPostponeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validation(parsed.error.issues);
    const reminders = getReminders();
    let day = reminders.find((r) => r.id === params.id);
    const sameDate = Date.parse(day?.remind_at ?? "") === Date.parse(parsed.data.occurrence_at);
    if (
      !day ||
      day.status === "done" ||
      day.status === "cancelled" ||
      (day.recurrence && !sameDate)
    ) {
      return errorResponse({ error: "not_found", detail: "recordatorio no encontrado" }, 404);
    }
    if (day.recurrence) {
      const next = new Date(day.remind_at);
      next.setDate(next.getDate() + 1);
      const series = day;
      day = { ...series, id: crypto.randomUUID(), recurrence: null, series_id: series.id };
      series.remind_at = next.toISOString();
      reminders.push(day);
    }
    day.remind_at = parsed.data.remind_at;
    day.status = Date.parse(day.remind_at) > Date.now() ? "pending" : "sent";
    return HttpResponse.json(day);
  }),

  // DELETE /v1/reminders/:id — con el id de una serie, también sus días.
  http.delete(apiUrl("/v1/reminders/:id"), ({ params }) => {
    const reminders = getReminders();
    if (!reminders.some((r) => r.id === params.id)) {
      return errorResponse({ error: "not_found", detail: "recordatorio no encontrado" }, 404);
    }
    remindersStore = reminders.filter((r) => r.id !== params.id && r.series_id !== params.id);
    return new HttpResponse(null, { status: 204 });
  }),

  // GET /v1/suggestions — "Ynara sugiere".
  http.get(apiUrl("/v1/suggestions"), () => {
    const body: SuggestionsResponse = { items: getSuggestions() };
    return HttpResponse.json(body);
  }),

  // GET /v1/recap — recap del día (CTA del wireframe 06 → sheet 15).
  http.get(apiUrl("/v1/recap"), () => HttpResponse.json(buildRecap(new Date()))),
];
