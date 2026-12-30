"use client";

import {
  type InfiniteData,
  keepPreviousData,
  type UseQueryResult,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  EpisodicMemoryPageSchema,
  type MemoryExport,
  MemoryExportSchema,
  type MemoryItemOut,
  type MemoryLayer,
  MemoryLayerSchema,
  type MemoryList,
  MemoryListSchema,
  type MemorySearchHit,
  type MemorySearchResponse,
  MemorySearchResponseSchema,
  type MemoryWipeConfirm,
  MemoryWipeConfirmSchema,
  type MemoryWipePreview,
  MemoryWipePreviewSchema,
  type MemoryWipeResult,
  MemoryWipeResultSchema,
  memoryOutSchemaFor,
  ProceduralMemoryPageSchema,
  type ProceduralMemoryPatch,
  ProceduralMemoryPatchSchema,
  SemanticMemoryPageSchema,
  type SemanticMemoryPatch,
  SemanticMemoryPatchSchema,
} from "@ynara/shared-schemas";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "../../api";
import { qk } from "../../query-keys";
import { entriesForLayer, relatedEntries, sessionRefOf, toTimelineEntries } from "./timeline";

/** El filtro activo del timeline: una capa puntual o todas. */
export type TimelineFilter = MemoryLayer | "all";

/** GET de la lista agrupada cruda. Compartido por timeline y relacionados. */
function fetchMemoryList() {
  return api.get<unknown>("/v1/memory").then((raw) => MemoryListSchema.parse(raw));
}

/**
 * La lista agrupada de `GET /v1/memory` tal cual (`MemoryList`): con la sesión
 * de origen, `is_sensitive` y la retención de cada ítem, que `useMemoryTimeline`
 * descarta al aplanar. Misma clave (`qk.memory.all()`) y mismo dato crudo que el
 * timeline y los relacionados: olvidar, corregir y borrar todo (que invalidan
 * `qk.memory.all()`) también la refrescan. La vista deriva lo suyo con `select`
 * propio o con `useMemo` sobre `data`.
 */
export function useMemoryList(): UseQueryResult<MemoryList> {
  return useQuery({ queryKey: qk.memory.all(), queryFn: fetchMemoryList });
}

/** Cuántos trae `GET /v1/memory` por capa sin `limit`: donde empieza lo que sigue. */
export const MEMORY_FIRST_PAGE = 50;
/** De a cuántos se pide lo que sigue de cada capa. Las costumbres van con el tope del backend. */
const NEXT_PAGE: Record<MemoryLayer, number> = { semantic: 50, episodic: 50, procedural: 100 };

type MemoryPage = { items: MemoryItemOut[]; total: number };

const PAGE_SCHEMAS = {
  semantic: SemanticMemoryPageSchema,
  episodic: EpisodicMemoryPageSchema,
  procedural: ProceduralMemoryPageSchema,
};

/** Lo que sigue de una capa. Cuelga de `qk.memory.all()`: invalidar la lista lo alcanza. */
const restKey = (layer: MemoryLayer) => [...qk.memory.all({ layer }), "rest"] as const;

/**
 * Lo que sigue de una capa después de la primera página de `useMemoryList`. No pide nada
 * hasta `more`, salvo que ya se haya traído en esta sesión.
 */
function useMemoryRest(layer: MemoryLayer, first: MemoryPage | undefined) {
  const queryClient = useQueryClient();
  const pending = first !== undefined && first.total > first.items.length;
  const [started, setStarted] = useState(
    () => queryClient.getQueryData(restKey(layer)) !== undefined,
  );
  const query = useInfiniteQuery({
    queryKey: restKey(layer),
    queryFn: async ({ pageParam }): Promise<MemoryPage> => {
      const raw = await api.get<unknown>(
        `/v1/memory?layer=${layer}&limit=${NEXT_PAGE[layer]}&offset=${pageParam}`,
      );
      return PAGE_SCHEMAS[layer].parse(raw);
    },
    initialPageParam: MEMORY_FIRST_PAGE,
    getNextPageParam: (last, _pages, offset) => {
      const next = offset + NEXT_PAGE[layer];
      return next < last.total ? next : undefined;
    },
    enabled: started && pending,
  });
  const { fetchNextPage, hasNextPage, data } = query;
  // Con todo a la vista (o la memoria borrada) la primera página alcanza.
  const pages = pending ? data?.pages : undefined;
  const total = first?.total;

  const more = useCallback(async () => {
    if (!pending) return;
    setStarted(true);
    if (data && !hasNextPage) {
      // No hay más páginas y falta alguno: se corrieron mientras se pedían.
      await queryClient.invalidateQueries({ queryKey: qk.memory.all() });
      return;
    }
    const result = await fetchNextPage({ cancelRefetch: false });
    if (result.isError) return;
    // La lista cambió entre una página y otra (se guardó o se olvidó algo): los `offset`
    // ya no son los mismos, así que se vuelve a pedir.
    if (result.data?.pages.at(-1)?.total !== total) {
      await queryClient.invalidateQueries({ queryKey: qk.memory.all() });
    }
  }, [pending, data, hasNextPage, fetchNextPage, queryClient, total]);

  return { pages, more, isFetching: query.isFetching, isError: pending && query.isError };
}

/** Una capa con lo que se trajo de más, sin repetidos (la primera página es la más nueva). */
function joinPages<T extends MemoryItemOut>(
  first: { items: T[]; total: number },
  rest: readonly MemoryPage[] | undefined,
): { items: T[]; total: number } {
  if (!rest) return first;
  const byId = new Map(first.items.map((item) => [item.id, item]));
  for (const page of rest) {
    for (const item of page.items as T[]) if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return { items: [...byId.values()], total: Math.max(first.total, byId.size) };
}

/**
 * La memoria entera, de a páginas. Arranca con la de `useMemoryList` (los 50 más nuevos de
 * cada capa) y `loadMore` suma los que siguen de las capas que se pidan. Las costumbres se
 * traen todas solas: vienen ordenadas por nombre y no por fecha, y la búsqueda del backend
 * no las mira. `total` de cada capa es cuántas hay de verdad.
 */
export function useMemoryPages() {
  const first = useMemoryList();
  const semantic = useMemoryRest("semantic", first.data?.semantic);
  const episodic = useMemoryRest("episodic", first.data?.episodic);
  const procedural = useMemoryRest("procedural", first.data?.procedural);

  const data = useMemo<MemoryList | undefined>(
    () =>
      first.data && {
        semantic: joinPages(first.data.semantic, semantic.pages),
        episodic: joinPages(first.data.episodic, episodic.pages),
        procedural: joinPages(first.data.procedural, procedural.pages),
      },
    [first.data, semantic.pages, episodic.pages, procedural.pages],
  );

  const missingHabits = data !== undefined && data.procedural.items.length < data.procedural.total;
  const { more: moreHabits, isFetching: fetchingHabits, isError: habitsFailed } = procedural;
  // Un intento por cada tanda que llega: si a una capa le falta algo que el backend no
  // manda, no queda pidiendo sin parar.
  const loadedHabits = data?.procedural.items.length ?? 0;
  const [askedAt, setAskedAt] = useState(-1);
  useEffect(() => {
    if (!missingHabits || fetchingHabits || habitsFailed || askedAt === loadedHabits) return;
    setAskedAt(loadedHabits);
    void moreHabits();
  }, [missingHabits, fetchingHabits, habitsFailed, askedAt, loadedHabits, moreHabits]);

  const rest = { semantic, episodic, procedural };
  return {
    data,
    isPending: first.isPending,
    isError: first.isError,
    refetch: first.refetch,
    /** Si ya están todas las costumbres (una que no aparece, no está). */
    habitsReady: data !== undefined && !missingHabits,
    habitsFailed,
    loadMore: (layers: readonly MemoryLayer[]) =>
      Promise.all(layers.map((layer) => rest[layer].more())),
    /** Alguna de esas capas no pudo traer lo que sigue. */
    restFailed: (layers: readonly MemoryLayer[]) => layers.some((layer) => rest[layer].isError),
  };
}

/**
 * Trae el timeline de memoria desde `GET /v1/memory` (real; en dev corre contra
 * el handler MSW que espeja el contrato). La validación Zod
 * (`@ynara/shared-schemas`) rechaza en cliente lo mismo que el backend, así un
 * contrato roto se ve en desarrollo, no en producción.
 *
 * Una sola query trae la lista agrupada completa y el filtro por capa se aplica
 * en `select` (client-side): los cambios de filtro son instantáneos (sin
 * refetch) y `useMemoryRelated` reusa exactamente la misma cache. Devuelve las
 * entradas ya ordenadas por fecha desc; el agrupado por bucket (que depende de
 * `now`) lo hace la vista para no fijar el tiempo en la query.
 */
export function useMemoryTimeline(filter: TimelineFilter) {
  return useQuery({
    queryKey: qk.memory.all(),
    queryFn: fetchMemoryList,
    select: (list) =>
      filter === "all" ? toTimelineEntries(list) : entriesForLayer(filter, list[filter].items),
  });
}

/**
 * Detalle de un ítem de memoria (`GET /v1/memory/{layer}/{ref}`). Parsea con el
 * schema `*Out` de la capa (el payload no trae discriminador embebido; la capa
 * la sabe el caller por la URL). Un 404 del backend (ref inexistente o ajena)
 * llega como `ApiError` con status 404, que la vista distingue de un error real.
 */
export function useMemoryDetail(
  layer: MemoryLayer,
  ref: string,
  /** `enabled: false` no pide nada (p. ej. hasta que se abra la hoja del detalle). */
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: qk.memory.detail(layer, ref),
    queryFn: async (): Promise<MemoryItemOut> => {
      const raw = await api.get<unknown>(`/v1/memory/${layer}/${encodeURIComponent(ref)}`);
      return memoryOutSchemaFor(layer).parse(raw);
    },
    enabled: options?.enabled ?? true,
  });
}

/**
 * Lo que trae un recuerdo pedido por su referencia: el ítem, o `gone` si ya no
 * está (lo olvidaste, venció o es ajeno: el backend da el mismo 404). «Ya no
 * está» no es un error: la pantalla lo dice tal cual.
 */
export type MemoryRefLookup = { status: "found"; item: MemoryItemOut } | { status: "gone" };

/**
 * Pide un recuerdo por capa y referencia (`GET /v1/memory/{layer}/{ref}`). Un 404
 * es `gone`; cualquier otro error se propaga.
 */
export async function fetchMemoryRef(layer: MemoryLayer, ref: string): Promise<MemoryRefLookup> {
  try {
    const raw = await api.get<unknown>(`/v1/memory/${layer}/${encodeURIComponent(ref)}`);
    return { status: "found", item: memoryOutSchemaFor(layer).parse(raw) };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { status: "gone" };
    throw err;
  }
}

/**
 * Un recuerdo del turno («Tenía a mano N recuerdos», `memory_refs` del `done`):
 * el texto se pide al desplegar, nunca viene en el stream. Con `ref` en `null`
 * (o `enabled: false`) no pide nada.
 */
export function useMemoryRef(
  memoryRef: { layer: MemoryLayer; ref: string } | null,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: qk.memory.ref(memoryRef?.layer ?? "", memoryRef?.ref ?? ""),
    queryFn: () => fetchMemoryRef(memoryRef?.layer as MemoryLayer, memoryRef?.ref ?? ""),
    enabled: memoryRef !== null && (options?.enabled ?? true),
    staleTime: 60_000,
  });
}

/**
 * Memorias relacionadas con `item`: las que comparten su sesión de origen.
 * Derivación de cliente sobre la misma lista del timeline (no hay endpoint de
 * relacionados); reusa la cache de `qk.memory.all()` vía `select`. Para una
 * capa sin sesión (procedural) el resultado es vacío.
 */
export function useMemoryRelated(layer: MemoryLayer, item: MemoryItemOut | undefined) {
  const sessionId = item ? sessionRefOf(layer, item) : null;
  return useQuery({
    queryKey: qk.memory.all(),
    queryFn: fetchMemoryList,
    enabled: item !== undefined,
    select: (list) =>
      relatedEntries(list, { sessionId, excludeLayer: layer, excludeRef: refOf(layer, item) }),
  });
}

/** Largo mínimo de query para disparar la búsqueda (evita pegar por una letra). */
export const SEARCH_MIN_LENGTH = 2;

/** El tope de `q` en el backend: más largo responde 422. */
const SEARCH_MAX_LENGTH = 200;

/**
 * Búsqueda por parecido (`GET /v1/memory/search?q=`) en todos los hechos y momentos. El
 * backend no mira las costumbres, no tiene piso de parecido (devuelve siempre los más
 * cercanos, aunque no tengan que ver) y cada consulta pide un embedding. Sólo se dispara
 * con una query de al menos `SEARCH_MIN_LENGTH` caracteres.
 *
 * `placeholderData: keepPreviousData`: cada query distinta es una entrada de
 * cache nueva (la queryKey incluye `q`); sin esto, `isLoading` volvía a true
 * entre tecla y tecla y la vista parpadeaba lista→skeleton→lista. Con esto se
 * mantienen los resultados previos mientras llega la nueva tanda (`isFetching`).
 */
export function useMemorySearch(query: string) {
  const q = query.trim().slice(0, SEARCH_MAX_LENGTH);
  return useQuery({
    queryKey: qk.memory.search(q),
    queryFn: async (): Promise<MemorySearchResponse> => {
      const raw = await api.get<unknown>(`/v1/memory/search?q=${encodeURIComponent(q)}`);
      return MemorySearchResponseSchema.parse(raw);
    },
    enabled: q.length >= SEARCH_MIN_LENGTH,
    placeholderData: keepPreviousData,
  });
}

/**
 * Los recuerdos enteros de unos resultados de búsqueda, en el mismo orden. El resultado no
 * dice si un momento es sensible, y sin eso no se puede mostrar. Los que ya no están (o no
 * se pudieron traer) se saltean. Comparte el cache con `useMemoryRef`.
 */
export function useMemoryHits(hits: readonly MemorySearchHit[]) {
  return useQueries({
    queries: hits.map(({ layer, ref }) => ({
      queryKey: qk.memory.ref(layer, ref),
      queryFn: () => fetchMemoryRef(layer, ref),
      staleTime: 60_000,
    })),
    combine: (results) => ({
      isPending: results.some((r) => r.isPending),
      isError: results.some((r) => r.isError),
      refetch: () => Promise.all(results.filter((r) => r.isError).map((r) => r.refetch())),
      found: results.flatMap((r, i) => {
        const hit = hits[i];
        return hit && r.data?.status === "found" ? [{ layer: hit.layer, item: r.data.item }] : [];
      }),
    }),
  });
}

/** La lista sin el ítem `ref` de `layer` (y su `total` un número menos). */
function withoutItem(list: MemoryList, layer: MemoryLayer, ref: string): MemoryList {
  const page = list[layer];
  const items = (page.items as MemoryItemOut[]).filter((item) => refOf(layer, item) !== ref);
  // Con más de una página puede ser uno de los que siguen: la cuenta baja igual.
  if (items.length === page.items.length && page.total === items.length) return list;
  // La capa y sus ítems se corresponden (salen de `list[layer]`): el cast solo
  // le devuelve a TS la relación que pierde al indexar con una unión.
  return { ...list, [layer]: { items, total: Math.max(0, page.total - 1) } } as MemoryList;
}

const EMPTY_LIST: MemoryList = {
  semantic: { items: [], total: 0 },
  episodic: { items: [], total: 0 },
  procedural: { items: [], total: 0 },
};

/** El identificador de detalle de un ítem (UUID o key). `""` si no hay item. */
function refOf(layer: MemoryLayer, item: MemoryItemOut | undefined): string {
  if (!item) return "";
  return layer === "procedural" && "key" in item ? item.key : "id" in item ? item.id : "";
}

/** Body del PATCH según la capa (semantic→content, procedural→value). */
export type MemoryPatch = SemanticMemoryPatch | ProceduralMemoryPatch;

/**
 * Edita un ítem (`PATCH /v1/memory/{layer}/{ref}`). Al confirmar, siembra el
 * detalle con el ítem actualizado e invalida `qk.memory.all()` (prefijo →
 * timeline + relacionados) para que la lista refleje el cambio. La capa
 * episódica no admite PATCH (el backend responde 405).
 */
export function usePatchMemory(layer: MemoryLayer, ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: MemoryPatch): Promise<MemoryItemOut> => {
      // Validar el body con el schema de la capa antes de salir: el cliente
      // rechaza lo mismo que el backend (content vacío/>4096, value no-objeto).
      const body =
        layer === "semantic"
          ? SemanticMemoryPatchSchema.parse(patch)
          : ProceduralMemoryPatchSchema.parse(patch);
      const raw = await api.patch<unknown>(`/v1/memory/${layer}/${encodeURIComponent(ref)}`, body);
      return memoryOutSchemaFor(layer).parse(raw);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(qk.memory.detail(layer, ref), updated);
      // El recuerdo pedido por referencia (los del turno) muestra el texto nuevo.
      queryClient.setQueryData<MemoryRefLookup>(qk.memory.ref(layer, ref), {
        status: "found",
        item: updated,
      });
      // Una búsqueda ya hecha tiene el texto anterior.
      queryClient.removeQueries({ queryKey: qk.memory.searches() });
      queryClient.invalidateQueries({ queryKey: qk.memory.all() });
    },
  });
}

/**
 * Borra un ítem (`DELETE /v1/memory/{layer}/{ref}`, 204 sin body). Limpia la
 * cache del detalle e invalida la lista. La navegación de vuelta a `/memoria`
 * la hace el componente (para poder confirmar primero).
 */
export function useDeleteMemory(layer: MemoryLayer, ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete<void>(`/v1/memory/${layer}/${encodeURIComponent(ref)}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: qk.memory.detail(layer, ref) });
      // Privacidad: lo olvidado no queda a la vista en los recuerdos de un turno.
      queryClient.removeQueries({ queryKey: qk.memory.ref(layer, ref) });
      // Ni en la lista mientras llega el refetch, ni en una búsqueda ya hecha.
      const further = queryClient.getQueryData<InfiniteData<MemoryPage>>(restKey(layer));
      const isIt = (item: MemoryItemOut) => refOf(layer, item) === ref;
      if (further?.pages.some((page) => page.items.some(isIt))) {
        queryClient.setQueryData<InfiniteData<MemoryPage>>(restKey(layer), {
          ...further,
          pages: further.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => !isIt(item)),
          })),
        });
      }
      queryClient.setQueryData<MemoryList>(qk.memory.all(), (list) =>
        list ? withoutItem(list, layer, ref) : list,
      );
      queryClient.removeQueries({ queryKey: qk.memory.searches() });
      queryClient.invalidateQueries({ queryKey: qk.memory.all() });
    },
  });
}

/**
 * Export de toda la memoria (`GET /v1/memory/export`). Mutation (no query): se
 * dispara con el click de "exportar", no en cada render. Valida el export
 * versionado con Zod; la vista convierte el JSON devuelto en una descarga.
 */
export function useMemoryExport() {
  return useMutation({
    mutationFn: async (): Promise<MemoryExport> => {
      const raw = await api.get<unknown>("/v1/memory/export");
      return MemoryExportSchema.parse(raw);
    },
  });
}

/**
 * Preview del wipe total (`POST /v1/memory/wipe?dry_run=true`): conteos por capa
 * de lo que se borraría. Read-only. Va por POST (no GET) a propósito — el backend
 * mueve la superficie destructiva fuera del verbo seguro para que ningún
 * prefetch/crawler la gatille. El cliente usa estos conteos como los `expected_*`
 * del execute.
 */
export function useMemoryWipePreview() {
  return useMutation({
    mutationFn: async (): Promise<MemoryWipePreview> => {
      const raw = await api.post<unknown>("/v1/memory/wipe?dry_run=true");
      return MemoryWipePreviewSchema.parse(raw);
    },
  });
}

/**
 * Ejecuta el wipe TOTAL (`POST /v1/memory/wipe`) — **DESTRUCTIVO e irreversible**.
 * El body lleva los `expected_*` (los conteos del preview fresco; guarda de
 * intención). Si no coinciden con el recount del backend, responde **409**
 * (`ApiError` con `MemoryWipeConflict` en `.body`) y **nada** se borra. Al
 * confirmar, invalida toda la cache de memoria (quedó vacía).
 */
export function useMemoryWipeExecute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (confirm: MemoryWipeConfirm): Promise<MemoryWipeResult> => {
      const body = MemoryWipeConfirmSchema.parse(confirm);
      const raw = await api.post<unknown>("/v1/memory/wipe", body);
      return MemoryWipeResultSchema.parse(raw);
    },
    onSuccess: () => {
      // Privacidad: después de borrar todo, ningún recuerdo queda en el cache
      // (ni en la lista si la recarga no llega, ni por referencia, ni en un detalle
      // abierto, ni en una búsqueda).
      queryClient.setQueryData<MemoryList>(qk.memory.all(), (list) => list && EMPTY_LIST);
      queryClient.invalidateQueries({ queryKey: qk.memory.all() });
      for (const layer of MemoryLayerSchema.options) {
        queryClient.removeQueries({ queryKey: restKey(layer) });
      }
      queryClient.removeQueries({ queryKey: qk.memory.refs() });
      queryClient.removeQueries({ queryKey: qk.memory.details() });
      queryClient.removeQueries({ queryKey: qk.memory.searches() });
    },
  });
}
