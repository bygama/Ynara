"use client";

import {
  type PlaceholderDataFunction,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type AgendaEvent,
  AgendaEventSchema,
  type EventCreate,
  type EventPatch,
  type EventsResponse,
  EventsResponseSchema,
  type OccurrenceMove,
  type OccurrenceMoved,
  OccurrenceMovedSchema,
} from "@ynara/shared-schemas";
import { z } from "zod";
import { ApiError, api } from "../../api";
import { qk } from "../../query-keys";
import { apiErrorCode } from "../integrations/api";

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
 * de 1 a 200; sin `limit` corta en 100). Las seis semanas de Hoy no llegan a 200 (una
 * serie es una fila) y el backend ordena por inicio: si corta, corta lo más lejano. Sin rango, la
 * lista de siempre (corta en 100; paginar con `offset` queda para cuando haga falta).
 */
export const EVENTS_RANGE_LIMIT = 200;

/**
 * Lo que se espera la respuesta de un evento solo (leerlo, editarlo, moverlo o borrarlo). Los
 * cambios de una serie van en fila: uno que no contesta frenaría a los que siguen.
 */
export const EVENT_TIMEOUT_MS = 30_000;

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
 * `total`: con rango, el tope de `EVENTS_RANGE_LIMIT` alcanza para las seis semanas de Hoy.
 */
export async function fetchEvents(range?: EventsRange): Promise<AgendaEvent[]> {
  if (range) EventsRangeSchema.parse(range);
  const raw = await api.get<unknown>(eventsPath(range));
  return EventsResponseSchema.parse(raw).items;
}

/** Opciones de `useEvents`. */
export type UseEventsOptions = {
  /**
   * Qué mostrar mientras llega un rango que todavía no está en el cache. Pasá
   * `keepPreviousData` de TanStack para que, al cambiar de semana, la vista siga
   * con la anterior en vez de vaciarse. Mientras `isPlaceholderData` es `true`,
   * `data` es **del rango anterior**: si lo expandís o filtrás por día, hacelo
   * sabiendo que todavía no es el rango pedido.
   */
  placeholderData?: AgendaEvent[] | PlaceholderDataFunction<AgendaEvent[]>;
};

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
export function useEvents(range?: EventsRange, options?: UseEventsOptions) {
  return useQuery({
    // Con rango, una entrada propia que cuelga de `all()`: crear, editar o borrar
    // (que invalidan `all()`) también la refrescan.
    queryKey: range ? qk.agenda.range(range.from, range.to) : qk.agenda.all(),
    queryFn: () => fetchEvents(range),
    placeholderData: options?.placeholderData,
  });
}

/**
 * Un evento por id (`GET /v1/events/{id}`), o `null` si no está: lo borraron o es de otra
 * cuenta (el backend da el mismo 404). Cualquier otro error se propaga.
 */
export async function fetchEventById(id: string): Promise<AgendaEvent | null> {
  try {
    const raw = await api.get<unknown>(`/v1/events/${encodeURIComponent(id)}`, {
      timeoutMs: EVENT_TIMEOUT_MS,
    });
    return AgendaEventSchema.parse(raw);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/**
 * El evento de un enlace o un aviso (`fetchEventById`): la lista está paginada y puede no
 * traerlo. Con `id` en `null` no pide nada.
 */
export function useEvent(id: string | null) {
  return useQuery({
    queryKey: qk.agenda.event(id ?? ""),
    queryFn: () => fetchEventById(id ?? ""),
    enabled: id !== null,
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
      queryClient.invalidateQueries({ queryKey: qk.agenda.event(id) });
    },
  });
}

/**
 * Como `usePatchEvent` pero con el `id` en la llamada, no en el hook. Para
 * editar cualquier evento desde un único punto (ej. drag-mover/redimensionar en
 * la grilla, donde el id sale del bloque arrastrado). Con `timeoutMs`, el pedido tiene plazo.
 * `repeatable` es solo para quien manda los cambios de a uno: sin fila, repetir el primero
 * pisaría al segundo.
 */
export function usePatchEventById({
  timeoutMs,
  repeatable,
}: {
  timeoutMs?: number;
  repeatable?: boolean;
} = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: EventPatch }): Promise<AgendaEvent> => {
      const raw = await api.patch<unknown>(`/v1/events/${encodeURIComponent(id)}`, patch, {
        timeoutMs,
        repeatable,
      });
      return AgendaEventSchema.parse(raw);
    },
    onSuccess: (_event, { id }) => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
      queryClient.invalidateQueries({ queryKey: qk.agenda.event(id) });
    },
  });
}

/**
 * Mueve una sola fecha de una serie (`POST /v1/events/{id}/occurrences/move`): la serie la
 * saltea y queda un evento suelto en la hora nueva.
 */
export async function moveOccurrence(id: string, move: OccurrenceMove): Promise<OccurrenceMoved> {
  const raw = await api.post<unknown>(
    `/v1/events/${encodeURIComponent(id)}/occurrences/move`,
    move,
    { timeoutMs: EVENT_TIMEOUT_MS },
  );
  return OccurrenceMovedSchema.parse(raw);
}

/** 409 `occurrence_not_found`: esa fecha no está en la serie (ya se movió o se salteó). */
export function isOccurrenceNotFoundError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    apiErrorCode(error) === "occurrence_not_found"
  );
}

/** `moveOccurrence`. Refresca la agenda también si falla: puede que esa fecha ya no esté. */
export function useMoveOccurrence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, move }: { id: string; move: OccurrenceMove }) => moveOccurrence(id, move),
    onSettled: (_moved, _error, { id }) => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
      queryClient.invalidateQueries({ queryKey: qk.agenda.event(id) });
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
      queryClient.invalidateQueries({ queryKey: qk.agenda.event(id) });
    },
  });
}

/**
 * Borra un evento por id (`DELETE /v1/events/{id}`). Un 404 cuenta como borrado:
 * ya no estaba (lo borró otra pestaña, o un pedido anterior que sí llegó).
 *
 * Sale con `keepalive: true`, para que el pedido termine aunque se cierre la
 * pestaña (el borrado diferido de «Deshacer» lo manda al irse). Va por el mismo
 * cliente que el resto (`api.delete`: token, perímetro y refresh), con estos
 * límites:
 * - Es cross-origin y lleva `Authorization`: el navegador manda antes un preflight
 *   (`OPTIONS`). Con la pestaña ya cerrada, que un `keepalive` con preflight
 *   llegue depende del navegador: es lo mejor posible, no una garantía.
 * - Si responde 401, la renovación de la sesión y el reintento son asíncronos: con
 *   la página ya ida no llegan a correr y el borrado se pierde (el evento vuelve a
 *   verse en la próxima carga).
 * - `keepalive` limita el cuerpo a 64 KB entre todos los pedidos en vuelo; este no
 *   lleva cuerpo.
 */
export async function deleteEventById(id: string): Promise<void> {
  try {
    await api.delete<void>(`/v1/events/${encodeURIComponent(id)}`, {
      keepalive: true,
      timeoutMs: EVENT_TIMEOUT_MS,
      repeatable: true,
    });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
}

/**
 * Como `useDeleteEvent` pero con el `id` en la llamada (`mutate(id)`), con
 * `keepalive` y el 404 como borrado (ver `deleteEventById`). Al borrarse, el
 * evento sale ya de todas las listas bajo `qk.agenda.all()` (con y sin rango):
 * si no, terminada la ventana de deshacer volvería a verse hasta el refetch.
 * Después invalida igual, para alinear con el servidor.
 */
export function useDeleteEventById() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: deleteEventById,
    onSuccess: (_void, id) => {
      queryClient.setQueriesData<AgendaEvent[]>({ queryKey: qk.agenda.all() }, (list) =>
        list?.filter((event) => event.id !== id),
      );
    },
    onSettled: (_void, _error, id) => {
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
      queryClient.invalidateQueries({ queryKey: qk.agenda.event(id) });
    },
  });
}

/** Re-exporta los tipos del dominio para los componentes (evita imports cruzados). */
export type {
  AgendaEvent,
  EventCreate,
  EventPatch,
  EventsResponse,
  OccurrenceMove,
  OccurrenceMoved,
};
