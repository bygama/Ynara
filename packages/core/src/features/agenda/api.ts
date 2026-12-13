"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AgendaEvent,
  AgendaEventSchema,
  type EventCreate,
  type EventPatch,
  type EventsResponse,
  EventsResponseSchema,
} from "@ynara/shared-schemas";
import { z } from "zod";
import { api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Un rango de la Agenda, `[from, to)`, en ISO 8601 **con huso**. Van los dos o
 * ninguno (el backend rechaza uno solo).
 */
export type EventsRange = { from: string; to: string };

/** Un rango válido: los dos extremos ISO con huso y `from` antes que `to`. */
const EventsRangeSchema = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
  })
  .refine((r) => Date.parse(r.from) < Date.parse(r.to), {
    message: "El rango tiene que terminar después de empezar",
  });

/**
 * Tope de eventos por pedido con rango: el máximo que acepta el backend (`limit`
 * de 1 a 200; sin `limit` corta en 100). Una semana no llega a 200. Sin rango, la
 * lista de siempre (corta en 100; paginar con `offset` queda para cuando haga falta).
 */
export const EVENTS_RANGE_LIMIT = 200;

/**
 * La ruta de `GET /v1/events`, con el rango si lo hay. `URLSearchParams` escapa el
 * `+` del huso como `%2B` (sin escapar, el servidor lo leería como un espacio).
 */
export function eventsPath(range?: EventsRange): string {
  if (!range) return "/v1/events";
  const params = new URLSearchParams({
    from: range.from,
    to: range.to,
    limit: String(EVENTS_RANGE_LIMIT),
  });
  return `/v1/events?${params.toString()}`;
}

/**
 * Trae los eventos (todos, o los que se cruzan con el rango y las series que lo
 * alcanzan). Valida el rango antes de salir. Devuelve los `items` y descarta
 * `total`: con rango, el tope de `EVENTS_RANGE_LIMIT` alcanza para una semana.
 */
export async function fetchEvents(range?: EventsRange): Promise<AgendaEvent[]> {
  if (range) EventsRangeSchema.parse(range);
  const raw = await api.get<unknown>(eventsPath(range));
  return EventsResponseSchema.parse(raw).items;
}

/**
 * Hooks de data de **Agenda**, compartidos web + mobile (ADR-012). Validación
 * Zod en cliente: un contrato roto se ve en dev.
 *
 * PROVISIONAL: corren contra mocks (no hay backend de eventos todavía —
 * `/v1/events`). Cuando exista `CalendarEvent` + CRUD, estos hooks no cambian
 * (solo se apaga el handler mock). Las vistas día/semana filtran por día sobre
 * la lista del `useEvents`.
 */
/**
 * El rango es parte de la clave del cache: pasalo estable (redondeado al día o a
 * la semana, no `new Date()` en cada render), o cada render es un pedido nuevo.
 */
export function useEvents(range?: EventsRange) {
  return useQuery({
    // Con rango, una entrada propia que cuelga de `all()`: crear, editar o borrar
    // (que invalidan `all()`) también la refrescan.
    queryKey: range ? qk.agenda.range(range.from, range.to) : qk.agenda.all(),
    queryFn: () => fetchEvents(range),
  });
}

/** Crea un evento (`POST /v1/events`) e invalida la lista. */
export function useCreateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (event: EventCreate): Promise<AgendaEvent> => {
      const raw = await api.post<unknown>("/v1/events", event);
      return AgendaEventSchema.parse(raw);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
    },
  });
}

/** Edita un evento (`PATCH /v1/events/{id}`, parcial) e invalida la lista. */
export function usePatchEvent(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: EventPatch): Promise<AgendaEvent> => {
      const raw = await api.patch<unknown>(`/v1/events/${encodeURIComponent(id)}`, patch);
      return AgendaEventSchema.parse(raw);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
    },
  });
}

/**
 * Como `usePatchEvent` pero con el `id` en la llamada, no en el hook. Para
 * editar cualquier evento desde un único punto (ej. drag-mover/redimensionar en
 * la grilla, donde el id sale del bloque arrastrado).
 */
export function usePatchEventById() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: EventPatch }): Promise<AgendaEvent> => {
      const raw = await api.patch<unknown>(`/v1/events/${encodeURIComponent(id)}`, patch);
      return AgendaEventSchema.parse(raw);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
    },
  });
}

/** Borra un evento (`DELETE /v1/events/{id}`, 204) e invalida la lista. */
export function useDeleteEvent(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete<void>(`/v1/events/${encodeURIComponent(id)}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
    },
  });
}

/** Re-exporta los tipos del dominio para los componentes (evita imports cruzados). */
export type { AgendaEvent, EventCreate, EventPatch, EventsResponse };
