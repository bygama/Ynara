"use client";

import {
  type Query,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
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
import { ApiError, api, SessionChangedError } from "../../api";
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

/** El máximo del backend, y lo que entra en un orden a mano. */
const TASKS_LIMIT = 200;

export function useTasks() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: qk.today.tasks(),
    queryFn: async (): Promise<Task[]> => {
      // Con un cambio en camino traería lo de antes: queda lo que se ve, y al terminar se pide.
      const shown = queryClient.getQueryData<Task[]>(qk.today.tasks());
      if (shown && writesOf(queryClient).count > 0) return shown;
      const raw = await api.get<unknown>(`/v1/tasks?limit=${TASKS_LIMIT}`);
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

/** Lo que se espera una respuesta: pasado esto, el cambio es una falla como cualquiera. */
const WRITE_DEADLINE_MS = 15_000;
/** El último tramo del plazo, aparte. */
const LAST_CALL_MS = 1_000;

/** En `last`, el lugar del orden a mano (no es de un pendiente). */
const ORDER = "order";

/** Lo que está en camino de una lista. */
type TaskWrites = {
  count: number;
  /** El último pedido de cada pendiente: el que sigue del mismo lo espera. */
  last: Map<string, Promise<void>>;
  /** Lo último confirmado de cada pendiente con cambios, y los que no contestaron, en orden. */
  drafts: Map<string, { saved: Task; changes: Partial<Task>[] }>;
  /** Lo mismo, para el orden a mano. */
  order: { saved: Task[]; asked: string[][] } | null;
};
/** Por lista y no por cliente: al cambiar de cuenta la caché se vacía y la que sigue es otra. */
const writes = new WeakMap<Query, TaskWrites>();

/** Lo que está en camino de la lista de ahora. Sin lista no se guarda: no hay qué cuidar. */
function writesOf(queryClient: QueryClient): TaskWrites {
  const list = queryClient.getQueryCache().find({ queryKey: qk.today.tasks() });
  const known = list && writes.get(list);
  if (known) return known;
  const mine: TaskWrites = { count: 0, last: new Map(), drafts: new Map(), order: null };
  if (list) writes.set(list, mine);
  return mine;
}

const readTasks = (queryClient: QueryClient) => queryClient.getQueryData<Task[]>(qk.today.tasks());

/** Cambia la lista de `mine`. Si ya es otra (cambió la cuenta), no la toca. */
function writeTasks(
  queryClient: QueryClient,
  mine: TaskWrites,
  change: (tasks: Task[]) => Task[],
): void {
  if (writesOf(queryClient) !== mine) return;
  queryClient.setQueryData<Task[]>(qk.today.tasks(), (curr) => curr && change(curr));
}

/** Empieza un cambio: se cuenta antes que nada, y se corta la lista que venía en camino. */
async function beginWrite(queryClient: QueryClient): Promise<TaskWrites> {
  const mine = writesOf(queryClient);
  mine.count++;
  await queryClient.cancelQueries({ queryKey: qk.today.tasks() });
  return mine;
}

/** Termina un cambio. Con el último se pide la lista: antes, traería lo viejo encima. */
function endWrite(queryClient: QueryClient, mine: TaskWrites | undefined): void {
  if (mine && --mine.count > 0) return;
  queryClient.invalidateQueries({ queryKey: qk.today.tasks() });
}

/** Con la página cerrándose u oculta no hay turno que esperar: lo que falta sale ya. */
const page = { watched: false, leaving: false, leaves: 0, waiting: new Set<() => void>() };
function watchPage(): void {
  // React Native tiene `window`, sin estos eventos.
  if (page.watched || typeof window === "undefined" || !window.addEventListener) return;
  page.watched = true;
  const leave = () => {
    page.leaving = true;
    page.leaves++;
    for (const go of page.waiting) go();
  };
  const stay = () => {
    page.leaving = false;
  };
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", stay);
  // En el teléfono el sistema puede cerrarla oculta, sin `pagehide`.
  document.addEventListener("visibilitychange", () =>
    document.visibilityState === "hidden" ? leave() : stay(),
  );
}

type WriteInit = { signal?: AbortSignal; keepalive?: boolean };
/**
 * Los cambios mandan cómo queda, no qué sumar: repetir uno da lo mismo (un alta, no). Salvo
 * que la página esté o se haya ocultado: ahí salen todos juntos, sin turno, y pisaría a otro.
 */
function again(init?: WriteInit) {
  const { leaves, leaving } = page;
  return { ...init, repeatable: () => !leaving && page.leaves === leaves };
}

/**
 * Manda un cambio cuando contestó lo que ya salió sobre lo mismo (`after`): dos toques al
 * mismo pendiente llegan en orden, y uno colgado no frena a los demás. `as` es el lugar que
 * ocupa él. Va con `keepalive`, así sobrevive a cerrar la página, y con un plazo.
 */
async function sendInTurn<T>(
  queryClient: QueryClient,
  { after, as }: { after: readonly string[]; as: string },
  send: (init: WriteInit) => Promise<T>,
): Promise<T> {
  watchPage();
  const mine = writesOf(queryClient);
  const { last } = mine;
  const before = after.flatMap((key) => last.get(key) ?? []);
  const sent = (async () => {
    if (before.length && !page.leaving) {
      await new Promise<void>((go) => {
        page.waiting.add(go);
        void Promise.all(before).then(() => {
          page.waiting.delete(go);
          go();
        });
      });
      // En la espera cambió la cuenta: saldría con la sesión de la otra.
      if (writesOf(queryClient) !== mine) throw new SessionChangedError();
    }
    return withDeadline(send);
  })();
  const done = sent.then(
    () => {},
    () => {},
  );
  last.set(as, done);
  void done.then(() => {
    if (last.get(as) === done) last.delete(as);
  });
  return sent;
}

/** Venció el plazo: no se sabe si el cambio llegó a guardarse. */
export class NoAnswerError extends Error {
  constructor() {
    super("El servidor no contestó a tiempo.");
    this.name = "NoAnswerError";
  }
}

/**
 * El plazo corre desde que sale, y vale aunque el pedido no haga caso a la señal. En dos
 * tramos: al volver a una página dormida los relojes vencen juntos, y el último le da un
 * momento a la respuesta que ya había llegado.
 */
function withDeadline<T>(send: (init: WriteInit) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let timer = setTimeout(() => {
      timer = setTimeout(() => {
        reject(new NoAnswerError());
        controller.abort();
      }, LAST_CALL_MS);
    }, WRITE_DEADLINE_MS - LAST_CALL_MS);
    send({ signal: controller.signal, keepalive: true })
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

/** ¿El pendiente ya no está? Lo borró el chat u otra sesión. */
export const isTaskGone = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** Cierra un cambio: con la respuesta queda confirmado; sin ella, devuelve cómo queda la fila. */
type Settle = (answer?: Task) => Task | undefined;

/**
 * Aplica `changes` a un pendiente. Si después falla, vuelve a lo último confirmado más lo
 * que siga en camino.
 */
function applyToTask(
  queryClient: QueryClient,
  mine: TaskWrites,
  id: string,
  changes: Partial<Task>,
): Settle {
  const { drafts } = mine;
  const row = readTasks(queryClient)?.find((t) => t.id === id);
  if (!row) return () => undefined;
  const draft = drafts.get(id) ?? { saved: row, changes: [] };
  drafts.set(id, draft);
  draft.changes.push(changes);
  const edit = (next: Partial<Task>) =>
    writeTasks(queryClient, mine, (tasks) =>
      tasks.map((t) => (t.id === id ? { ...t, ...next } : t)),
    );
  edit(changes);
  return (answer) => {
    draft.changes = draft.changes.filter((c) => c !== changes);
    if (!draft.changes.length) drafts.delete(id);
    if (answer) draft.saved = answer;
    const now: Task = Object.assign({}, draft.saved, ...draft.changes);
    if (!answer) {
      edit(Object.fromEntries((Object.keys(changes) as (keyof Task)[]).map((k) => [k, now[k]])));
    }
    return now;
  };
}

/** Cómo termina un cambio que falló: el que ya no está sale de la lista, sin volver atrás. */
function failTask(
  queryClient: QueryClient,
  id: string,
  error: unknown,
  context: { mine: TaskWrites; settle: Settle } | undefined,
): void {
  if (!context) return;
  context.settle();
  if (isTaskGone(error)) {
    writeTasks(queryClient, context.mine, (tasks) => tasks.filter((t) => t.id !== id));
  }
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
    mutationFn: (task: Task): Promise<Task> =>
      sendInTurn(queryClient, { after: [task.id], as: task.id }, (init) =>
        patchTask(task.id, { status: flip(task.status) }, init),
      ),
    onMutate: async (task: Task) => {
      const mine = await beginWrite(queryClient);
      // El mismo estado que se manda, no el opuesto al de la lista: pudo cambiar en el medio.
      return {
        mine,
        settle: applyToTask(queryClient, mine, task.id, { status: flip(task.status) }),
      };
    },
    onSuccess: (answer, _task, context) => context.settle(answer),
    onError: (error, task, context) => failTask(queryClient, task.id, error, context),
    onSettled: (_data, _error, _vars, context) => {
      endWrite(queryClient, context?.mine);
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
  return useMutation({
    mutationFn: async (task: Task): Promise<void> => {
      try {
        // También después del orden que salió con ella: sin ella, el backend lo rechaza.
        await sendInTurn(queryClient, { after: [task.id, ORDER], as: task.id }, (init) =>
          api.delete<void>(`/v1/tasks/${encodeURIComponent(task.id)}`, again(init)),
        );
      } catch (err) {
        if (!isTaskGone(err)) throw err;
      }
    },
    onMutate: async (task: Task) => {
      const mine = await beginWrite(queryClient);
      const at = readTasks(queryClient)?.findIndex((t) => t.id === task.id) ?? -1;
      // Sin cambios propios: es para saber cómo vuelve si otro cambio suyo también falla.
      const settle = applyToTask(queryClient, mine, task.id, {});
      writeTasks(queryClient, mine, (curr) => curr.filter((t) => t.id !== task.id));
      return { mine, at, settle };
    },
    onSuccess: (_data, _task, context) => {
      context.settle();
    },
    onError: (_err, _task, context) => {
      // Vuelve solo esa fila, a su lugar: el resto pudo cambiar en el medio.
      const row = context?.settle();
      if (!context || !row) return;
      const { mine, at } = context;
      writeTasks(queryClient, mine, (curr) =>
        curr.some((t) => t.id === row.id) ? curr : [...curr.slice(0, at), row, ...curr.slice(at)],
      );
    },
    onSettled: (_data, _error, _vars, context) => {
      endWrite(queryClient, context?.mine);
      queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
    },
  });
}

/**
 * Suma un pendiente (`POST /v1/tasks`, 201 con el `Task`). Valida el body antes
 * de salir (título de 1 a 200 caracteres, sin `status`: arranca `pending`).
 */
export async function createTask(body: TaskCreate, init?: WriteInit): Promise<Task> {
  const raw = await api.post<unknown>("/v1/tasks", TaskCreateSchema.parse(body), init);
  return TaskSchema.parse(raw);
}

/**
 * «Sumar un pendiente» en Hoy. Al confirmar, la tarea entra al cache en el acto
 * (sin esperar el refetch) y se re-sincronizan las tareas y lo que se deriva de
 * ellas (sugerencias y recap).
 */
export function useCreateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TaskCreate) => withDeadline((init) => createTask(body, init)),
    onMutate: () => {
      const mine = writesOf(queryClient);
      mine.count++;
      return { mine };
    },
    onSuccess: (task, _body, { mine }) => writeTasks(queryClient, mine, (curr) => [...curr, task]),
    onSettled: (_data, _error, _vars, context) => {
      endWrite(queryClient, context?.mine);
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
export async function patchTask(id: string, patch: TaskUpdate, init?: WriteInit): Promise<Task> {
  const body = TaskUpdateSchema.parse(patch);
  const raw = await api.patch<unknown>(`/v1/tasks/${encodeURIComponent(id)}`, body, again(init));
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
    mutationFn: ({ id, patch }: { id: string; patch: TaskUpdate }) =>
      sendInTurn(queryClient, { after: [id], as: id }, (init) => patchTask(id, patch, init)),
    onMutate: async ({ id, patch }) => {
      const mine = await beginWrite(queryClient);
      return { mine, settle: applyToTask(queryClient, mine, id, definedOnly(patch)) };
    },
    onSuccess: (answer, _vars, context) => context.settle(answer),
    onError: (error, { id }, context) => failTask(queryClient, id, error, context),
    onSettled: (_data, _error, _vars, context) => {
      endWrite(queryClient, context?.mine);
      queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
    },
  });
}

/** Guarda el orden a mano de los pendientes (`POST /v1/tasks/reorder`, 204). */
export async function reorderTasks(ids: string[], init?: WriteInit): Promise<void> {
  await api.post<void>("/v1/tasks/reorder", TaskReorderSchema.parse({ ids }), again(init));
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

/** `tasks` en el orden de `wanted`, sin tocar nada más de cada una; las nuevas, al final. */
function inOrderOf(tasks: Task[], wanted: readonly Task[]): Task[] {
  const known = new Map(tasks.map((t) => [t.id, t]));
  const ordered = wanted.flatMap((old) => {
    const task = known.get(old.id);
    return task ? [{ ...task, position: old.position }] : [];
  });
  const placed = new Set(wanted.map((t) => t.id));
  return [...ordered, ...tasks.filter((t) => !placed.has(t.id))];
}

/** Aplica un orden y devuelve cómo cerrarlo, como `applyToTask`. */
function applyOrder(
  queryClient: QueryClient,
  mine: TaskWrites,
  ids: string[],
): (saved: boolean) => void {
  const tasks = readTasks(queryClient);
  if (!tasks) return () => {};
  const order = mine.order ?? { saved: tasks, asked: [] };
  mine.order = order;
  order.asked.push(ids);
  writeTasks(queryClient, mine, (curr) => withOrder(curr, ids));
  return (saved) => {
    order.asked = order.asked.filter((asked) => asked !== ids);
    if (saved) order.saved = withOrder(order.saved, ids);
    else {
      const now = order.asked.reduce(withOrder, order.saved);
      writeTasks(queryClient, mine, (curr) => inOrderOf(curr, now));
    }
    if (!order.asked.length && mine.order === order) mine.order = null;
  };
}

/**
 * Reordenar los pendientes a mano. Recibe los ids en el orden nuevo (alcanza con los que
 * están a la vista). Optimista: la lista cambia al instante y vuelve si el request falla.
 */
export function useReorderTasks() {
  const queryClient = useQueryClient();
  return useMutation({
    // Espera a los cambios de los que mueve, pero ellos no lo esperan: el orden no los toca.
    mutationFn: (ids: string[]) =>
      sendInTurn(queryClient, { after: [...ids, ORDER], as: ORDER }, (init) =>
        reorderTasks(ids, init),
      ),
    onMutate: async (ids: string[]) => {
      const mine = await beginWrite(queryClient);
      return { mine, settle: applyOrder(queryClient, mine, ids) };
    },
    onSuccess: (_data, _ids, context) => context.settle(true),
    onError: (_err, _ids, context) => context?.settle(false),
    onSettled: (_data, _error, _ids, context) => endWrite(queryClient, context?.mine),
  });
}

/** Re-exporta los tipos del cache para los componentes (evita imports cruzados). */
export type { Recap, Suggestion, Task, TaskCreate, TasksResponse, TaskUpdate };
