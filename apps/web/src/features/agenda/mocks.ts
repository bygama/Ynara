import { expand } from "@ynara/core/features/agenda/expand";
import {
  type AgendaEvent,
  type ApiErrorBody,
  EventCreateSchema,
  EventPatchSchema,
  type EventsResponse,
  OccurrenceMoveSchema,
} from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { env } from "@/lib/env";
import { accountMockSeed } from "@/lib/mockAccount";
import { startOfWeek } from "./format";

/**
 * Handlers MSW de la **Agenda** (build-plan Fase F) — **PROVISIONALES**: no hay
 * backend de eventos todavía (track backend: `CalendarEvent` model + CRUD
 * `/v1/events`, gate regla #1 + decisión modelo propio). La UI día/semana corre
 * contra estos handlers tipados con los Zod de `@ynara/shared-schemas`; cuando
 * el endpoint real exista, se apaga el handler y la UI queda sin tocar.
 *
 * El store es **mutable y cacheado** (como Hoy / memoria): crear, editar o
 * borrar un evento persiste durante la sesión, así el optimismo de los hooks
 * tiene contra qué reconciliar.
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

function errorResponse(body: ApiErrorBody, status: number) {
  return HttpResponse.json(body, { status });
}

function validationError(issues: ReadonlyArray<{ message: string; path: PropertyKey[] }>) {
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

/** UUIDs estables de los eventos demo (para que patch/delete matcheen por id). */
const EVENT_IDS = {
  sistemas: "0193d001-0000-4000-8000-000000000001",
  gym: "0193d001-0000-4000-8000-000000000002",
  catedra: "0193d001-0000-4000-8000-000000000003",
  tesis: "0193d001-0000-4000-8000-000000000004",
  cumple: "0193d001-0000-4000-8000-000000000005",
  desayuno: "0193d001-0000-4000-8000-000000000006",
  banco: "0193d001-0000-4000-8000-000000000007",
  lectura: "0193d001-0000-4000-8000-000000000008",
  entrega: "0193d001-0000-4000-8000-000000000009",
  viaje: "0193d001-0000-4000-8000-00000000000a",
  yoga: "0193d001-0000-4000-8000-00000000000b",
} as const;

/** El huso del navegador, para la serie (ADR-023: `recurrence` pide `time_zone`). */
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** ISO (UTC) del día `dayOffset` (0 = lunes) a las `hour:minute` locales de la semana de `now`. */
function atWeekDay(now: Date, dayOffset: number, hour: number, minute: number): string {
  const d = startOfWeek(now);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

/**
 * Eventos demo, fechados relativo a la semana de `now` para que las vistas
 * día/semana se vean vivas (wireframes 10/11): un par de bloques de estudio, uno
 * de bienestar, una reunión y algo de la vida. Mezcla de modos y un `tentative`.
 * Para las grillas de Semana y Mes: un lunes cargado (seis eventos, dos que se
 * pisan), un día completo, un viaje de tres días que sigue en la semana que viene,
 * una serie semanal y el cumple, que cruza la medianoche. Lo nuevo cae el lunes, el
 * martes o es de días enteros: a partir del miércoles, «lo próximo» sigue igual.
 */
export function buildEvents(now: Date): AgendaEvent[] {
  return [
    {
      id: EVENT_IDS.sistemas,
      title: "Clase de Sistemas",
      start_at: atWeekDay(now, 0, 10, 0),
      duration_min: 90,
      mode: "estudio",
      status: "confirmed",
      location: "Aula Magna",
    },
    {
      id: EVENT_IDS.gym,
      title: "Gym",
      start_at: atWeekDay(now, 0, 18, 30),
      duration_min: 60,
      mode: "bienestar",
      status: "confirmed",
      location: null,
    },
    {
      id: EVENT_IDS.catedra,
      title: "Reunión con cátedra",
      start_at: atWeekDay(now, 2, 16, 0),
      duration_min: 45,
      mode: "productividad",
      status: "confirmed",
      location: "Aula 3",
      notes: "Llevar el avance impreso y las dudas del capítulo 2.",
      meeting_url: "https://meet.example.com/catedra",
    },
    {
      id: EVENT_IDS.tesis,
      title: "Bloque de tesis",
      start_at: atWeekDay(now, 3, 9, 0),
      duration_min: 120,
      mode: "estudio",
      status: "tentative",
      location: null,
    },
    {
      id: EVENT_IDS.cumple,
      title: "Cumple de Caro",
      start_at: atWeekDay(now, 5, 21, 0),
      duration_min: 180,
      mode: "vida",
      status: "confirmed",
      location: "Casa de Caro",
    },
    {
      id: EVENT_IDS.desayuno,
      title: "Desayuno de equipo",
      start_at: atWeekDay(now, 0, 8, 0),
      duration_min: 60,
      mode: "productividad",
      status: "confirmed",
      location: null,
    },
    {
      id: EVENT_IDS.banco,
      title: "Llamada con el banco",
      start_at: atWeekDay(now, 0, 10, 30),
      duration_min: 30,
      mode: "productividad",
      status: "confirmed",
      location: null,
    },
    {
      id: EVENT_IDS.lectura,
      title: "Lectura de Redes",
      start_at: atWeekDay(now, 0, 20, 0),
      duration_min: 60,
      mode: "estudio",
      status: "confirmed",
      location: null,
    },
    {
      id: EVENT_IDS.entrega,
      title: "Entrega del TP de Redes",
      start_at: atWeekDay(now, 1, 0, 0),
      duration_min: 24 * 60,
      all_day: true,
      mode: "estudio",
      status: "confirmed",
      location: null,
    },
    {
      id: EVENT_IDS.viaje,
      title: "Viaje a Córdoba",
      start_at: atWeekDay(now, 5, 0, 0),
      duration_min: 3 * 24 * 60,
      all_day: true,
      mode: "vida",
      status: "confirmed",
      location: "Córdoba",
    },
    {
      id: EVENT_IDS.yoga,
      title: "Yoga",
      start_at: atWeekDay(now, 0, 7, 0),
      duration_min: 60,
      mode: "bienestar",
      status: "confirmed",
      location: null,
      time_zone: localZone(),
      recurrence: ["RRULE:FREQ=WEEKLY"],
    },
  ];
}

/** Un evento del store: el contrato suma `source` (ADR-041); `google` es de solo lectura. */
type StoredEvent = AgendaEvent & { source?: "ynara" | "google" };

let store: StoredEvent[] | null = null;

/** Store mutable cacheado: seedea una sola vez y persiste mutaciones en la sesión. */
function getStore(): StoredEvent[] {
  // Una cuenta nueva (`ynara.mock.cuenta`, `lib/mockAccount.ts`) arranca sin eventos.
  if (!store) store = accountMockSeed() === "demo" ? buildEvents(new Date()) : [];
  return store;
}

/** Ids de los eventos importados de Google (ADR-041): estables para que desconectar los saque. */
const GOOGLE_IDS = [
  "0193d002-0000-4000-8000-000000000001",
  "0193d002-0000-4000-8000-000000000002",
  "0193d002-0000-4000-8000-000000000003",
] as const;

/** Trae unos eventos «de Google» a la agenda del mock (conectar o actualizar). Idempotente. */
export function importGoogleEventsMock(now: Date = new Date()): number {
  const list = getStore();
  const day = (offset: number, hour: number, minute: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };
  const imported: StoredEvent[] = [
    {
      id: GOOGLE_IDS[0],
      title: "Dentista",
      start_at: day(0, 17, 30),
      duration_min: 45,
      mode: null,
      status: "confirmed",
      location: null,
      source: "google",
    },
    {
      id: GOOGLE_IDS[1],
      title: "Cena con Mica",
      start_at: day(1, 21, 0),
      duration_min: 120,
      mode: null,
      status: "confirmed",
      location: null,
      source: "google",
    },
    {
      id: GOOGLE_IDS[2],
      title: "Retiro de pasaje",
      start_at: day(2, 11, 0),
      duration_min: 30,
      mode: null,
      status: "confirmed",
      location: null,
      source: "google",
    },
  ];
  for (const event of imported) {
    if (!list.some((e) => e.id === event.id)) list.push(event);
  }
  return imported.length;
}

/** Saca los eventos importados (desconectar). */
export function removeGoogleEventsMock(): void {
  const list = getStore();
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.source === "google") list.splice(i, 1);
  }
}

function readOnlyResponse() {
  return HttpResponse.json(
    {
      detail: {
        code: "event_read_only",
        message: "Este evento viene de Google Calendar y es de solo lectura.",
      },
    },
    { status: 409 },
  );
}

/** Vuelve los eventos al estado inicial (tests que no dependen del orden). */
export function resetAgendaMocks(): void {
  store = null;
}

export const agendaHandlers = [
  // GET /v1/events — todos, o con `from` + `to` (ISO con huso, los dos o ninguno) lo
  // que se cruza con `[from, to)` más las series con `recurrence` que arrancan antes
  // de `to`, como el backend.
  http.get(apiUrl("/v1/events"), ({ request }) => {
    const url = new URL(request.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if ((from === null) !== (to === null)) {
      return errorResponse({ error: "validation", detail: "from y to van juntos" }, 422);
    }
    let items = getStore();
    if (from !== null && to !== null) {
      // Como el backend: ISO con huso (Z o ±hh:mm) y `from` antes que `to`.
      const withOffset = /(Z|[+-]\d{2}:\d{2})$/;
      const start = Date.parse(from);
      const end = Date.parse(to);
      if (
        !withOffset.test(from) ||
        !withOffset.test(to) ||
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start >= end
      ) {
        return errorResponse({ error: "validation", detail: "rango inválido" }, 422);
      }
      items = items.filter((e) => {
        const begins = Date.parse(e.start_at);
        if (e.recurrence?.length) return begins < end;
        return begins < end && begins + e.duration_min * 60_000 > start;
      });
    }
    const body: EventsResponse = { items, total: items.length };
    return HttpResponse.json(body);
  }),

  // GET /v1/events/:id — uno solo (el de un enlace o un aviso).
  http.get(apiUrl("/v1/events/:id"), ({ params }) => {
    const event = getStore().find((e) => e.id === params.id);
    return event
      ? HttpResponse.json(event)
      : HttpResponse.json({ detail: "evento no encontrado" }, { status: 404 });
  }),

  // POST /v1/events — crear. `status` arranca "confirmed"; mode/location → null por default.
  http.post(apiUrl("/v1/events"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = EventCreateSchema.safeParse(json);
    if (!parsed.success) return validationError(parsed.error.issues);
    const created: StoredEvent = {
      id: crypto.randomUUID(),
      title: parsed.data.title,
      start_at: parsed.data.start_at,
      duration_min: parsed.data.duration_min,
      mode: parsed.data.mode ?? null,
      status: "confirmed",
      location: parsed.data.location ?? null,
      // Calendario v2 (ADR-023): lo que el contrato acepta, el mock lo guarda.
      ...(parsed.data.all_day ? { all_day: true } : {}),
      ...(parsed.data.time_zone ? { time_zone: parsed.data.time_zone } : {}),
      ...(parsed.data.recurrence?.length ? { recurrence: parsed.data.recurrence } : {}),
      notes: parsed.data.notes ?? null,
      meeting_url: parsed.data.meeting_url ?? null,
    };
    getStore().push(created);
    return HttpResponse.json(created, { status: 201 });
  }),

  // PATCH /v1/events/:id — editar (parcial). Los campos no enviados quedan intactos.
  http.patch(apiUrl("/v1/events/:id"), async ({ params, request }) => {
    const json = await request.json().catch(() => null);
    const parsed = EventPatchSchema.safeParse(json);
    if (!parsed.success) return validationError(parsed.error.issues);
    const event = getStore().find((e) => e.id === params.id);
    if (!event) {
      return errorResponse({ error: "not_found", detail: "evento inexistente" }, 404);
    }
    if (event.source === "google") return readOnlyResponse();
    Object.assign(event, parsed.data);
    return HttpResponse.json(event);
  }),

  // POST /v1/events/:id/occurrences/move — una sola fecha de una serie pasa a un evento suelto.
  http.post(apiUrl("/v1/events/:id/occurrences/move"), async ({ params, request }) => {
    const json = await request.json().catch(() => null);
    const parsed = OccurrenceMoveSchema.safeParse(json);
    if (!parsed.success) return validationError(parsed.error.issues);
    const series = getStore().find((e) => e.id === params.id);
    if (!series) {
      return HttpResponse.json({ detail: "evento no encontrado" }, { status: 404 });
    }
    if (series.source === "google") return readOnlyResponse();
    const { occurrence_start, start_at, duration_min } = parsed.data;
    const stamp = new Date(occurrence_start).toISOString();
    const found =
      series.recurrence?.length &&
      expand(series, {
        from: stamp,
        to: new Date(Date.parse(stamp) + 1000).toISOString(),
      }).find((i) => Math.floor((Date.parse(i.start_at) - Date.parse(stamp)) / 1000) === 0);
    if (!found) {
      return HttpResponse.json(
        {
          detail: {
            code: "occurrence_not_found",
            message: "Esa fecha ya no está en este evento.",
          },
        },
        { status: 409 },
      );
    }
    // `expand` da la hora de la serie: los primeros diez caracteres son su día.
    const skipped = series.all_day
      ? `EXDATE;VALUE=DATE:${found.start_at.slice(0, 10).replaceAll("-", "")}`
      : `EXDATE:${stamp.replace(/[-:]|\.\d+/g, "")}`;
    series.recurrence = [...(series.recurrence ?? []), skipped];
    const event: StoredEvent = {
      ...series,
      id: crypto.randomUUID(),
      start_at,
      duration_min: duration_min ?? series.duration_min,
      recurrence: null,
    };
    getStore().push(event);
    return HttpResponse.json({ series, event });
  }),

  // DELETE /v1/events/:id — borrar (204).
  http.delete(apiUrl("/v1/events/:id"), ({ params }) => {
    const list = getStore();
    const idx = list.findIndex((e) => e.id === params.id);
    if (idx === -1) {
      return errorResponse({ error: "not_found", detail: "evento inexistente" }, 404);
    }
    if (list[idx]?.source === "google") return readOnlyResponse();
    list.splice(idx, 1);
    return new HttpResponse(null, { status: 204 });
  }),
];
