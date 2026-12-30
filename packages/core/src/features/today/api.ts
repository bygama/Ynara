"use client";

import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Recap,
  RecapSchema,
  type Suggestion,
  SuggestionsResponseSchema,
  type Task,
  type TaskCreate,
  TaskCreateSchema,
  TaskReorderSchema,
  TaskSchema,
  type TaskStatus,
  type TasksResponse,
  TasksResponseSchema,
  type TaskUpdate,
  TaskUpdateSchema,
} from "@ynara/shared-schemas";
import { ApiError, api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Hooks de data de "Hoy", compartidos web + mobile (ADR-012). Validación Zod
 * en cliente: un contrato roto se ve en dev.
 *
 * `/v1/tasks` (listar, togglear, reordenar y borrar), `/v1/suggestions` y `/v1/recap` ya
 * existen en el backend.
 * `suggestions`/`recap` son la v1 DERIVADA de las tareas del usuario (sin LLM
 * todavía; la generación con voz propia por LLM es roadmap F). `notImplementedOr`
 * se mantiene como guard defensivo: si alguno volviera a 404 (deploy desfasado), el
 * hook degrada limpio a vacío en vez de romper Hoy.
 */

/**
 * Helper de degradación graceful (guard defensivo). Convierte un 404 en el valor
 * `fallback` en vez de propagar error: hoy `/v1/suggestions` y `/v1/recap` existen,
 * pero si un deploy quedara desfasado y devolviera 404, Hoy renderiza sin bloqueos.
 * Otros errores (5xx, red, 401…) siguen propagando para que react-query los trate
 * como error real y el usuario pueda reintentar.
 */
async function notImplementedOr<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return fallback;
    throw err;
  }
}

export function useTasks() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: qk.today.tasks(),
    queryFn: async (): Promise<Task[]> => {
      // Con un cambio en camino traería lo de antes: queda lo que se ve, y al terminar se pide.
      const shown = queryClient.getQueryData<Task[]>(qk.today.tasks());
      if (shown && isWritingTasks(queryClient)) return shown;
      const raw = await api.get<unknown>("/v1/tasks");
      return TasksResponseSchema.parse(raw).items;
    },
  });
}

export function useSuggestions() {
  return useQuery({
    queryKey: qk.today.suggestions(),
    queryFn: (): Promise<Suggestion[]> =>
      notImplementedOr(
        api
          .get<unknown>("/v1/suggestions")
          .then((raw) => SuggestionsResponseSchema.parse(raw).items),
        [],
      ),
  });
}

export function useRecap() {
  return useQuery({
    queryKey: qk.today.recap(),
    queryFn: (): Promise<Recap | undefined> =>
      notImplementedOr(
        api.get<unknown>("/v1/recap").then((raw) => RecapSchema.parse(raw)),
        undefined,
      ),
  });
}

/**
 * Los cambios de pendientes salen de a uno, en el orden en que se hicieron: dos toques
 * seguidos no se cruzan en el camino. Lo optimista se ve igual enseguida. (El `scope` de
 * una mutación es fijo por hook: por eso la fila es de todos y no una por pendiente.)
 */
const TASK_WRITES = {
  mutationKey: [...qk.today.tasks(), "write"],
  scope: { id: "today.tasks" },
} as const;

/** Los clientes cuyo último cambio ya terminó: su mutación todavía cuenta como en camino. */
const settling = new WeakSet<QueryClient>();

const isWritingTasks = (queryClient: QueryClient) =>
  !settling.has(queryClient) &&
  queryClient.isMutating({ mutationKey: TASK_WRITES.mutationKey }) > 0;

/** Pide la lista de nuevo cuando termina el último cambio: antes, traería lo viejo encima. */
function refreshTasks(queryClient: QueryClient) {
  if (queryClient.isMutating({ mutationKey: TASK_WRITES.mutationKey }) > 1) return;
  settling.add(queryClient);
  queryClient.invalidateQueries({ queryKey: qk.today.tasks() });
  settling.delete(queryClient);
}

/** Aplica `changes` a un pendiente y devuelve cómo volver atrás solo eso. */
function applyToTask(queryClient: QueryClient, id: string, changes: Partial<Task>): () => void {
  const key = qk.today.tasks();
  const before = queryClient.getQueryData<Task[]>(key)?.find((t) => t.id === id);
  const update = (change: (task: Task) => Partial<Task>) =>
    queryClient.setQueryData<Task[]>(key, (curr) =>
      curr?.map((t) => (t.id === id ? { ...t, ...change(t) } : t)),
    );
  update(() => changes);
  return () => {
    if (!before) return;
    // Lo que otro cambio ya pisó queda como lo dejó ese.
    const mine = Object.keys(changes) as (keyof Task)[];
    update((now) =>
      Object.fromEntries(mine.filter((k) => now[k] === changes[k]).map((k) => [k, before[k]])),
    );
  };
}

/** El estado opuesto: el check togglea pending↔done. */
function flip(status: TaskStatus): TaskStatus {
  return status === "done" ? "pending" : "done";
}

/**
 * Togglea el estado de una prioridad (`PATCH /v1/tasks/{id}`) con update
 * optimista: el check responde al toque al instante y, si el request falla, se
 * revierte solo esa fila. `onSettled` re-sincroniza con el server por las dudas.
 */
export function useToggleTask() {
  const queryClient = useQueryClient();
  return useMutation({
    ...TASK_WRITES,
    mutationFn: async (task: Task): Promise<Task> => {
      const raw = await api.patch<unknown>(`/v1/tasks/${task.id}`, { status: flip(task.status) });
      return TaskSchema.parse(raw);
    },
    onMutate: async (task: Task) => {
      await queryClient.cancelQueries({ queryKey: qk.today.tasks() });
      // El mismo estado que se manda, no el opuesto al de la lista: pudo cambiar en el medio.
      return { undo: applyToTask(queryClient, task.id, { status: flip(task.status) }) };
    },
    onError: (_err, _task, context) => context?.undo(),
    onSettled: () => {
      refreshTasks(queryClient);
      // «Cómo te fue hoy» cuenta lo que se completó hoy.
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
    },
  });
}

/**
 * Borra una prioridad (`DELETE /v1/tasks/{id}`) con update optimista: la fila
 * se va al instante y, si el request falla, vuelve. Un 404 cuenta como borrada:
 * ya no estaba (la borró el chat u otra sesión). Al asentarse re-sincroniza las
 * tareas y lo que se deriva de ellas (sugerencias y recap).
 */
export function useDeleteTask() {
  const queryClient = useQueryClient();
  const key = qk.today.tasks();
  return useMutation({
    mutationKey: TASK_WRITES.mutationKey,
    mutationFn: async (task: Task): Promise<void> => {
      try {
        // `keepalive`: el borrado diferido de la web puede salir al cerrar la
        // pestaña, y así el request sobrevive a la descarga.
        await api.delete<void>(`/v1/tasks/${encodeURIComponent(task.id)}`, { keepalive: true });
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
    },
    onMutate: async (task: Task) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Task[]>(key);
      queryClient.setQueryData<Task[]>(key, (curr) => curr?.filter((t) => t.id !== task.id));
      return { previous };
    },
    onError: (_err, task, context) => {
      // Vuelve solo esa fila, a su lugar: el resto pudo cambiar en el medio.
      const at = context?.previous?.findIndex((t) => t.id === task.id) ?? -1;
      const row = context?.previous?.[at];
      if (!row) return;
      queryClient.setQueryData<Task[]>(key, (curr) =>
        !curr || curr.some((t) => t.id === row.id)
          ? curr
          : [...curr.slice(0, at), row, ...curr.slice(at)],
      );
    },
    onSettled: () => {
      refreshTasks(queryClient);
      queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
    },
  });
}

/**
 * Suma un pendiente (`POST /v1/tasks`, 201 con el `Task`). Valida el body antes
 * de salir (título de 1 a 200 caracteres, sin `status`: arranca `pending`).
 */
export async function createTask(body: TaskCreate): Promise<Task> {
  const raw = await api.post<unknown>("/v1/tasks", TaskCreateSchema.parse(body));
  return TaskSchema.parse(raw);
}

/**
 * «Sumar un pendiente» en Hoy. Al confirmar, la tarea entra al cache en el acto
 * (sin esperar el refetch) y se re-sincronizan las tareas y lo que se deriva de
 * ellas (sugerencias y recap).
 */
export function useCreateTask() {
  const queryClient = useQueryClient();
  const key = qk.today.tasks();
  return useMutation({
    mutationKey: TASK_WRITES.mutationKey,
    mutationFn: createTask,
    onSuccess: (task) => {
      queryClient.setQueryData<Task[]>(key, (curr) => (curr ? [...curr, task] : curr));
    },
    onSettled: () => {
      refreshTasks(queryClient);
      queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
    },
  });
}

/** Saca las claves sin valor: un `undefined` no es un cambio (`null` sí: limpia). */
function definedOnly(patch: TaskUpdate): Partial<Task> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<Task>;
}

/**
 * Cambio parcial de un pendiente (`PATCH /v1/tasks/{id}`): cualquier subconjunto
 * de `status`, `title`, `scheduled_at`, `mode` y `priority`, al menos uno.
 * `scheduled_at` y `mode` se limpian con `null`. Valida antes de salir.
 */
export async function patchTask(id: string, patch: TaskUpdate): Promise<Task> {
  const body = TaskUpdateSchema.parse(patch);
  const raw = await api.patch<unknown>(`/v1/tasks/${encodeURIComponent(id)}`, body);
  return TaskSchema.parse(raw);
}

/**
 * La hoja del pendiente: corregir el título, pasar a mañana, retintar, marcar
 * importante. Optimista como el check (`useToggleTask`, que sigue igual): el
 * cambio se ve al instante y, si el request falla, se revierte.
 */
export function usePatchTask() {
  const queryClient = useQueryClient();
  return useMutation({
    ...TASK_WRITES,
    mutationFn: ({ id, patch }: { id: string; patch: TaskUpdate }) => patchTask(id, patch),
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: qk.today.tasks() });
      return { undo: applyToTask(queryClient, id, definedOnly(patch)) };
    },
    onError: (_err, _vars, context) => context?.undo(),
    onSettled: () => {
      refreshTasks(queryClient);
      queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
    },
  });
}

/** Guarda el orden a mano de los pendientes (`POST /v1/tasks/reorder`, 204). */
export async function reorderTasks(ids: string[]): Promise<void> {
  await api.post<void>("/v1/tasks/reorder", TaskReorderSchema.parse({ ids }));
}

/**
 * `tasks` con los pendientes de `ids` en ese orden, en los lugares que ya ocupaban, y con su
 * `position` nueva. Es la misma regla que el backend (`TaskStore.reorder`), para que lo
 * optimista coincida con lo guardado: numera todos los pendientes y no toca las hechas.
 */
export function withOrder(tasks: readonly Task[], ids: readonly string[]): Task[] {
  const pending = new Map(tasks.filter((t) => t.status === "pending").map((t) => [t.id, t]));
  const wanted = ids.flatMap((id) => pending.get(id) ?? []);
  const moved = new Set(ids);
  let next = 0;
  let position = 0;
  return tasks.map((t) => {
    if (!pending.has(t.id)) return t;
    const task = moved.has(t.id) ? (wanted[next++] ?? t) : t;
    return { ...task, position: position++ };
  });
}

/**
 * `tasks` con el orden que había en `previous`, sin tocar nada más de cada una. Si ya no
 * están como las dejó `applied` (se volvieron a mover), quedan como están.
 */
function undoOrder(tasks: Task[], previous: readonly Task[], applied: readonly Task[]): Task[] {
  const moved = new Map(applied.map((t) => [t.id, t.position]));
  if (tasks.some((t) => moved.has(t.id) && moved.get(t.id) !== t.position)) return tasks;
  const known = new Map(tasks.map((t) => [t.id, t]));
  const back = previous.flatMap((old) => {
    const task = known.get(old.id);
    return task ? [{ ...task, position: old.position }] : [];
  });
  return [...back, ...tasks.filter((t) => !previous.some((old) => old.id === t.id))];
}

/**
 * Reordenar los pendientes a mano. Recibe los ids en el orden nuevo (alcanza con los que
 * están a la vista). Optimista: la lista cambia al instante y vuelve si el request falla.
 */
export function useReorderTasks() {
  const queryClient = useQueryClient();
  const key = qk.today.tasks();
  return useMutation({
    ...TASK_WRITES,
    mutationFn: reorderTasks,
    onMutate: async (ids: string[]) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Task[]>(key);
      const applied = previous && withOrder(previous, ids);
      if (applied) queryClient.setQueryData<Task[]>(key, applied);
      return { previous, applied };
    },
    onError: (_err, _ids, context) => {
      const { previous, applied } = context ?? {};
      if (previous && applied) {
        queryClient.setQueryData<Task[]>(key, (curr) => curr && undoOrder(curr, previous, applied));
      }
    },
    onSettled: () => refreshTasks(queryClient),
  });
}

/** Re-exporta los tipos del cache para los componentes (evita imports cruzados). */
export type { Recap, Suggestion, Task, TaskCreate, TasksResponse, TaskUpdate };
