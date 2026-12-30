import { ModeSchema } from "@ynara/shared-schemas";
import type { PersistStorage, StateStorage, StorageValue } from "zustand/middleware";
import type { ChatSessionMeta, ChatUiMessage } from "./store";

/** Tope de sesiones recientes retenidas en disco por dispositivo. */
export const MAX_PERSISTED_SESSIONS = 30;

/** Tope de mensajes recientes retenidos en disco por sesión. */
export const MAX_PERSISTED_MESSAGES_PER_SESSION = 100;

/** Las conversaciones y sus mensajes: lo que se guarda del chat. */
export type ChatHistory = {
  sessions: Record<string, ChatSessionMeta>;
  messages: Record<string, ChatUiMessage[]>;
};

/**
 * Devuelve una copia del mensaje sin lo efímero, que no se persiste:
 * `reasoning`, `activity` (lo que hacía Ynara con el stream abierto) y
 * `workFrom` (el tramo de trabajo en curso). Si el mensaje no tiene ninguno,
 * lo devuelve tal cual sin copiar.
 */
export function stripEphemeral(message: ChatUiMessage): ChatUiMessage {
  if (
    message.reasoning === undefined &&
    message.activity === undefined &&
    message.workFrom === undefined
  )
    return message;
  const { activity: _activity, workFrom: _workFrom, ...copy } = message;
  copy.reasoning = undefined;
  return copy;
}

/**
 * Acota el historial persistido a las últimas `maxSessions` sesiones (por
 * `updatedAt` descendente) y los últimos `maxMessages` mensajes por sesión,
 * descartando lo efímero (`reasoning`, `activity`) y listas huérfanas. Las fijadas se guardan siempre
 * (son pocas: `MAX_PINNED_SESSIONS`) y el resto llena el lugar que queda.
 */
export function pruneChatHistory(
  sessions: Record<string, ChatSessionMeta>,
  messages: Record<string, ChatUiMessage[]>,
  maxSessions: number = MAX_PERSISTED_SESSIONS,
  maxMessages: number = MAX_PERSISTED_MESSAGES_PER_SESSION,
): { sessions: Record<string, ChatSessionMeta>; messages: Record<string, ChatUiMessage[]> } {
  const byRecency = Object.entries(sessions).sort(([, a], [, b]) => b.updatedAt - a.updatedAt);
  const pinned = byRecency.filter(([, s]) => s.pinned);
  const rest = byRecency.filter(([, s]) => !s.pinned);
  const keptEntries = [...pinned, ...rest.slice(0, Math.max(0, maxSessions - pinned.length))];

  const nextSessions: Record<string, ChatSessionMeta> = {};
  const nextMessages: Record<string, ChatUiMessage[]> = {};

  for (const [sid, session] of keptEntries) {
    nextSessions[sid] = session;
    const list = messages[sid];
    if (list) {
      const sliced = list.length > maxMessages ? list.slice(-maxMessages) : list;
      nextMessages[sid] = sliced.map(stripEphemeral);
    }
  }

  return { sessions: nextSessions, messages: nextMessages };
}

/** Un mensaje con el turno abierto: la pregunta que sale o la respuesta que llega. */
export function isInFlight(message: ChatUiMessage): boolean {
  return message.status === "streaming" || message.status === "sending";
}

/**
 * Cuánto puede pasar sin señales de un turno de otra pestaña antes de darlo por muerto. Una
 * que se cierra lo deja asentado al irse; esto cubre a la que no pudo (el sistema la mató).
 * No es lo que puede durar un turno (el backend llega a 9 minutos): el que sigue avisa cada
 * `TURN_BEAT_MS` (`keepStreamAlive`).
 */
export const TURN_GRACE_MS = 3 * 60 * 1000;

/** Cada cuánto avisa un turno que sigue. Una pestaña de fondo corre sus timers una vez por minuto. */
export const TURN_BEAT_MS = 60 * 1000;

/**
 * Baja a un estado terminal lo que se guardó con un turno abierto y ya no tiene
 * quién lo siga (la app se cerró en el medio): la respuesta con texto queda en
 * "error" con lo que se llegó a leer, el lugar vacío de una que no llegó se va,
 * y la pregunta queda en "error", con su «Reintentar». `isAlive`: el que sí lo tiene.
 */
export function settleInterrupted(
  list: readonly ChatUiMessage[],
  isAlive: (message: ChatUiMessage) => boolean = () => false,
): ChatUiMessage[] {
  const settled: ChatUiMessage[] = [];
  for (const message of list) {
    if (!isInFlight(message) || isAlive(message)) {
      settled.push(message);
      continue;
    }
    if (message.role === "assistant") {
      const question = settled.at(-1);
      if (question?.role === "user") settled[settled.length - 1] = { ...question, status: "error" };
      if (message.text === "") continue;
    }
    settled.push({ ...message, status: "error" });
  }
  return settled;
}

/**
 * Lo que se sacó a propósito (charlas y mensajes), por id: cuándo (`Date.now()`), en
 * negativo si después volvió («Deshacer»). Sin esto, algo que falta en una pestaña no se
 * distingue de algo que esa pestaña todavía no vio. Entre dos marcas vale la última.
 */
export type RemovalMarks = Record<string, number>;

/** Cuántas marcas se guardan: las más nuevas. */
const MAX_REMOVAL_MARKS = 500;

function joinMarks(a: RemovalMarks, b: RemovalMarks | undefined): RemovalMarks {
  const out = { ...a };
  for (const [id, at] of Object.entries(b ?? {})) {
    if (Math.abs(at) > Math.abs(out[id] ?? 0)) out[id] = at;
  }
  return out;
}

function capMarks(marks: RemovalMarks): RemovalMarks {
  const all = Object.entries(marks);
  if (all.length <= MAX_REMOVAL_MARKS) return marks;
  return Object.fromEntries(
    all.sort(([, a], [, b]) => Math.abs(b) - Math.abs(a)).slice(0, MAX_REMOVAL_MARKS),
  );
}

const NO_CHATS: ChatHistory = { sessions: {}, messages: {} };

/** Suma a `marks` lo que esta pestaña sacó (o devolvió) desde `known`. */
function markRemovals(marks: RemovalMarks, known: ChatHistory, mine: ChatHistory): RemovalMarks {
  const out = { ...marks };
  const now = Date.now();
  const mark = (id: string, sign: 1 | -1) => {
    out[id] = sign * Math.max(now, Math.abs(out[id] ?? 0) + 1);
  };
  const back = (id: string) => {
    if ((out[id] ?? 0) > 0) mark(id, -1);
  };
  for (const id of Object.keys(known.sessions)) if (!mine.sessions[id]) mark(id, 1);
  for (const id of Object.keys(mine.sessions)) {
    const before = known.messages[id];
    const list = mine.messages[id];
    if (!known.sessions[id]) back(id);
    if (before === list) continue;
    const had = new Set(before?.map((m) => m.id));
    const has = new Set(list?.map((m) => m.id));
    for (const m of had) if (!has.has(m)) mark(m, 1);
    for (const m of has) if (!had.has(m)) back(m);
  }
  return out;
}

const sameSaved = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Una charla que las dos pestañas cambiaron: de cada dato vale el que se tocó acá. */
function mergeSession(
  mine: ChatSessionMeta,
  theirs: ChatSessionMeta,
  known: ChatSessionMeta | undefined,
): ChatSessionMeta {
  if (known === undefined || sameSaved(mine, theirs)) return mine;
  if (mine === known) return theirs;
  const out: Record<string, unknown> = { ...theirs };
  for (const key of new Set([...Object.keys(mine), ...Object.keys(known)]) as Set<
    keyof ChatSessionMeta
  >) {
    if (mine[key] === known[key]) continue;
    if (mine[key] === undefined) delete out[key];
    else out[key] = mine[key];
  }
  out.updatedAt = Math.max(mine.updatedAt, theirs.updatedAt);
  return out as ChatSessionMeta;
}

/** Cuál va primero de dos mensajes que ninguna de las dos listas tiene juntos. */
function goesFirst(a: ChatUiMessage, b: ChatUiMessage): boolean {
  // Una respuesta sigue a su pregunta: no la separa la pregunta de la otra pestaña.
  if ((a.role === "user") !== (b.role === "user")) return a.role !== "user";
  const byTime = (a.at ?? 0) - (b.at ?? 0);
  return byTime === 0 ? a.id < b.id : byTime < 0;
}

/** Las dos listas en una, por id. Da el mismo orden empezando por cualquiera de las dos. */
function weave(
  a: readonly ChatUiMessage[],
  b: readonly ChatUiMessage[],
  pick: (a: ChatUiMessage, b: ChatUiMessage) => ChatUiMessage,
): ChatUiMessage[] {
  const inA = new Map(a.map((m) => [m.id, m]));
  const inB = new Map(b.map((m) => [m.id, m]));
  const out = new Map<string, ChatUiMessage>();
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const x = a[i];
    const y = b[j];
    const onlyX = x !== undefined && !inB.has(x.id);
    const onlyY = y !== undefined && !inA.has(y.id);
    if (x && (onlyX ? !onlyY || goesFirst(x, y) : !onlyY)) {
      const other = inB.get(x.id);
      if (!out.has(x.id)) out.set(x.id, other ? pick(x, other) : x);
      i += 1;
      if (y?.id === x.id) j += 1;
    } else if (y) {
      const other = inA.get(y.id);
      if (!out.has(y.id)) out.set(y.id, other ? pick(other, y) : y);
      j += 1;
    }
  }
  return [...out.values()];
}

/**
 * Lo de esta pestaña y lo guardado, unidos por id. `known` es lo que esta pestaña tenía
 * la última vez que leyó o escribió: lo que cambió desde ahí vale como está acá; lo demás,
 * como está guardado. Lo marcado en `gone` no vuelve. Lo que no cambia conserva su
 * referencia (y lo que no se guarda, como el razonamiento).
 */
export function mergeSavedChats(
  saved: ChatHistory | undefined,
  mine: ChatHistory,
  known: ChatHistory = mine,
  gone: RemovalMarks = {},
): ChatHistory {
  const theirs = saved ?? NO_CHATS;
  const isGone = (id: string) => (gone[id] ?? 0) > 0;
  const out: ChatHistory = { sessions: {}, messages: {} };
  for (const id of new Set([...Object.keys(theirs.sessions), ...Object.keys(mine.sessions)])) {
    if (isGone(id)) continue;
    const a = mine.sessions[id];
    const b = theirs.sessions[id];
    const session = a && b ? mergeSession(a, b, known.sessions[id]) : (a ?? b);
    if (session) out.sessions[id] = session;
    const here = mine.messages[id];
    const there = theirs.messages[id];
    if (!here || !there) {
      const list = here ?? there;
      if (list)
        out.messages[id] = list.some((m) => isGone(m.id))
          ? list.filter((m) => !isGone(m.id))
          : list;
      continue;
    }
    const before = new Map(known.messages[id]?.map((m) => [m.id, m]));
    const list = weave(here, there, (m, other) =>
      m !== before.get(m.id) || sameSaved(stripEphemeral(m), other) ? m : other,
    ).filter((m) => !isGone(m.id));
    const same = list.length === here.length && list.every((m, i) => m === here[i]);
    out.messages[id] = same ? here : list;
  }
  return out;
}

function swallowPromise(result: unknown): void {
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    void Promise.resolve(result).catch(() => {});
  }
}

/**
 * Envuelve un `StateStorage` para el store de chat:
 * - Saltea escrituras mientras `isStreaming()` es `true` (evita serializar y
 *   escribir todo el historial en cada token; el store lo pone solo mientras
 *   aplica un cambio del stream, así lo demás se guarda aunque haya uno abierto).
 * - Envuelve lecturas, escrituras y borrados en `try/catch` (y atrapa rechazos
 *   async) para que un disco/cuota llena nunca rompa la conversación.
 */
export function createChatStorage(base: StateStorage, isStreaming: () => boolean): StateStorage {
  return {
    getItem: (name) => {
      try {
        const res = base.getItem(name);
        if (res && typeof (res as PromiseLike<string | null>).then === "function") {
          return Promise.resolve(res).catch(() => null);
        }
        return res;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      if (isStreaming()) return;
      try {
        swallowPromise(base.setItem(name, value));
      } catch {
        // Cuota llena o storage no disponible: el chat sigue en memoria.
      }
    },
    removeItem: (name) => {
      try {
        swallowPromise(base.removeItem(name));
      } catch {
        // best-effort
      }
    },
  };
}

/**
 * Lo que esta pestaña ya tiene guardado después de leer. Lo que cambió y todavía no
 * escribió (el texto que va llegando) sigue como estaba en `known`: si se diera por
 * guardado, la próxima lectura lo pisaría con lo viejo del disco.
 */
function savedSoFar(merged: ChatHistory, mine: ChatHistory, known: ChatHistory): ChatHistory {
  const out: ChatHistory = { sessions: {}, messages: {} };
  for (const [id, session] of Object.entries(merged.sessions)) {
    out.sessions[id] = session === mine.sessions[id] ? (known.sessions[id] ?? session) : session;
    const here = new Set(mine.messages[id]);
    const before = new Map(known.messages[id]?.map((m) => [m.id, m]));
    out.messages[id] = (merged.messages[id] ?? []).flatMap((m) =>
      here.has(m) ? (before.get(m.id) ?? []) : m,
    );
  }
  return out;
}

/** De quién son las charlas, para no guardar ni mostrar las de otra cuenta. */
export type ChatAccount = {
  /** La cuenta con la que está abierta esta pestaña. */
  current: () => string | null;
  /** La que quedó guardada: otra pestaña pudo cambiarla y el aviso no haber llegado. */
  saved: () => string | null;
};

/** Lo guardado que esta versión no entiende (lo escribió una más nueva), tal cual. */
type Unread = { sessions: Record<string, unknown>; messages: Record<string, unknown[]> };

type SavedChats = ChatHistory & { owner?: string | null; gone?: RemovalMarks; unread?: Unread };

export const isPromise = (value: unknown): value is Promise<string | null> =>
  typeof (value as PromiseLike<unknown> | null)?.then === "function";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown) => (isRecord(value) ? value : {});

const ROLES: readonly unknown[] = ["user", "assistant", "system"] satisfies ChatUiMessage["role"][];
const STATUSES: readonly unknown[] = [
  "sending",
  "streaming",
  "done",
  "error",
  "degraded",
  "canceled",
] satisfies ChatUiMessage["status"][];

function isMessage(value: unknown): value is ChatUiMessage {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.text === "string" &&
    ROLES.includes(value.role) &&
    STATUSES.includes(value.status) &&
    [value.actions, value.steps, value.memoryRefs].every((l) => l === undefined || Array.isArray(l))
  );
}

/** Un mensaje que no se puede mostrar pero tampoco es basura: otro estado, otra forma. */
const isUnread = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) &&
  !isMessage(value) &&
  [value.id, value.role, value.status].every((field) => typeof field === "string");

/**
 * Lo guardado, sin lo que el store no puede usar: una charla o un mensaje con otra forma
 * rompería la unión, y con ella el envío. Lo que no se entiende va aparte (`unread`).
 */
function usable(state: unknown): SavedChats {
  const { sessions, messages, gone, owner } = record(state);
  const unread: Unread = { sessions: {}, messages: {} };
  const out: SavedChats = { sessions: {}, messages: {}, unread };
  const lists = record(messages);
  for (const [id, value] of Object.entries(record(sessions))) {
    const list = Array.isArray(lists[id]) ? (lists[id] as unknown[]) : [];
    if (!isRecord(value) || typeof value.mode !== "string") continue;
    if (!ModeSchema.safeParse(value.mode).success) {
      unread.sessions[id] = value;
      unread.messages[id] = list;
      continue;
    }
    if (list.some(isUnread)) unread.messages[id] = list;
    const time = (at: unknown) => (typeof at === "number" ? at : 0);
    const { title, firstBackendId, ...rest } = value;
    out.sessions[id] = {
      ...rest,
      ...(typeof title === "string" ? { title } : {}),
      ...(typeof firstBackendId === "string" ? { firstBackendId } : {}),
      id,
      createdAt: time(value.createdAt),
      updatedAt: time(value.updatedAt),
    } as ChatSessionMeta;
    out.messages[id] = list.filter(isMessage);
  }
  if (owner !== undefined) out.owner = owner as string | null;
  if (isRecord(gone)) {
    out.gone = Object.fromEntries(
      Object.entries(gone).filter((mark): mark is [string, number] => typeof mark[1] === "number"),
    );
  }
  return out;
}

/** La lista que se guarda, con los mensajes que no se entienden de `raw` en su lugar. */
function keepUnread(list: readonly ChatUiMessage[], raw: readonly unknown[]): unknown[] {
  const out: unknown[] = [...list];
  const at = (id: unknown) => out.findIndex((m) => (m as ChatUiMessage).id === id);
  // Va detrás del que tenía antes. Si ese ya no está, o es otro (se editó o se repitió la
  // pregunta: cambia su hora), se descartó junto con lo que seguía.
  let next = 0;
  for (const value of raw) {
    if (isMessage(value)) {
      const i = at(value.id);
      next = i !== -1 && list.find((m) => m.id === value.id)?.at === value.at ? i + 1 : -1;
    } else if (isUnread(value) && next !== -1 && at(value.id) === -1) {
      out.splice(next, 0, value);
      next += 1;
    }
  }
  return out;
}

/** Lo que se escribe: las charlas con su dueño, y lo que no se entendió, como estaba. */
function serialize({ unread, ...saved }: SavedChats, version = 0): string {
  const sessions: Record<string, unknown> = { ...saved.sessions };
  const messages: Record<string, unknown[]> = { ...saved.messages };
  for (const [id, list] of Object.entries(unread?.messages ?? {})) {
    const mine = saved.messages[id];
    if (mine) messages[id] = keepUnread(mine, list);
    else if (unread?.sessions[id]) {
      sessions[id] = unread.sessions[id];
      messages[id] = list;
    }
  }
  return JSON.stringify({ state: { ...saved, sessions, messages }, version });
}

function parseSaved(raw: string | null): StorageValue<SavedChats> | null {
  if (raw === null) return null;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!isRecord(saved)) return null;
    return {
      state: usable(saved.state),
      version: typeof saved.version === "number" ? saved.version : 0,
    };
  } catch {
    return null;
  }
}

/** Dónde se guardan las charlas. */
export const CHATS_KEY = "ynara.chat";

/**
 * Dónde se guardan las que llevan dueño (web). Es otra clave porque una pestaña abierta desde
 * antes sigue escribiendo la de siempre, sin dueño ni unión, y pisaría lo de las demás.
 */
export const OWNED_CHATS_KEY = "ynara.chats";

/**
 * Cómo se guarda y se lee el historial del store de chat. Mientras `isStreaming()` es
 * `true` no se escribe ni se serializa nada.
 *
 * Con un storage sincrónico (web) lo comparten todas las pestañas: cada escritura relee lo
 * guardado y lo une con lo de acá (`mergeSavedChats`), así ninguna pisa a otra. Uno
 * asincrónico (mobile) lo escribe una sola app: se escribe lo que hay en memoria.
 *
 * Con `account`, lo guardado lleva su dueño: lo de otra cuenta, o sin dueño, ni se lee ni se
 * queda en memoria, y con la cuenta cambiada no se escribe. Lo de antes de que hubiera dueño
 * está en `CHATS_KEY`: se muda al abrir la app (`adoptOldKey`), ya con dueño.
 */
export function createChatPersistence(
  base: StateStorage,
  isStreaming: () => boolean,
  account?: ChatAccount,
) {
  const storage = createChatStorage(base, isStreaming);
  let shared = true;
  let opened = false;
  let owner: string | null = null;
  let known = NO_CHATS;
  let gone: RemovalMarks = {};
  let unread: Unread | undefined;
  // Los mensajes de los turnos que se abrieron acá: nadie más los da por muertos.
  const own = new Set<string>();
  // Los lugares vacíos de turnos que se dieron por muertos acá y siguen en lo guardado (la
  // otra pestaña todavía puede terminarlos): se sacan cuando otra respuesta los reemplaza.
  let abandoned: { questionId: string; id: string }[] = [];
  let wiping = false;

  /** Olvida todo: la próxima escritura vacía lo guardado en vez de unirse a ello. */
  const wipe = () => {
    known = NO_CHATS;
    gone = {};
    unread = undefined;
    own.clear();
    wiping = true;
    if (account) storage.removeItem(CHATS_KEY);
  };

  /** El backend aceptó otra vez esa pregunta: el turno que se dio por muerto no vuelve. */
  const supersede = (questionId: string) => {
    for (const lost of abandoned) {
      if (lost.questionId === questionId) gone[lost.id] = Date.now();
    }
  };

  /**
   * Pasa a `key` lo que guardó la versión anterior, y lo borra de su clave. Es de `me`: cerrar
   * la sesión siempre vació las charlas. Sin sesión abierta no se sabe de quién es, y se
   * descarta. Si `key` ya tiene charlas, se unen solo si son de la misma cuenta y comparten
   * alguna; si no, lo pudo dejar otra persona, y también se descarta.
   */
  const adoptOldKey = (key: string, me: string | null): string | null => {
    const raw = storage.getItem(CHATS_KEY);
    if (typeof raw !== "string") return null;
    // Primero se borra: las dos copias podrían no entrar.
    storage.removeItem(CHATS_KEY);
    let next = parseSaved(raw)?.state;
    if (!next || me === null || (next.owner !== undefined && next.owner !== me)) return null;
    const saved = parseSaved(storage.getItem(key) as string | null)?.state;
    if (saved) {
      const shares = Object.keys(next.sessions).some((id) => saved.sessions[id]);
      if (saved.owner !== me || !shares) return null;
      next = { ...saved, ...mergeSavedChats(saved, next, next, saved.gone) };
    }
    const text = serialize({ ...next, owner: me });
    storage.setItem(key, text);
    if (storage.getItem(key) !== text) storage.setItem(CHATS_KEY, raw);
    return text;
  };

  const ours = (saved: SavedChats | undefined): SavedChats | undefined =>
    account && saved?.owner !== owner ? undefined : saved;

  /** Lo que queda en memoria al leer: al abrir la app o cuando otra pestaña escribió. */
  const read = (value: unknown, current: ChatHistory): ChatHistory => {
    let mine: ChatHistory = { sessions: current.sessions, messages: current.messages };
    if (account) {
      const me = account.current();
      if (opened && me !== owner) {
        mine = NO_CHATS;
        known = NO_CHATS;
        gone = {};
        own.clear();
      }
      owner = me;
    }
    opened = true;
    const theirs = ours(value as SavedChats | undefined);
    unread = theirs?.unread;
    gone = joinMarks(gone, theirs?.gone);
    const merged = mergeSavedChats(theirs, mine, known, gone);
    const now = Date.now();
    abandoned = [];
    for (const [id, list] of Object.entries(merged.messages)) {
      if (!list.some(isInFlight)) continue;
      const touched = merged.sessions[id]?.updatedAt ?? 0;
      const settled = settleInterrupted(list, (m) => {
        if (own.has(m.id)) return true;
        const since = Math.max(m.at ?? 0, (m.role === "user" ? touched : m.aliveAt) ?? 0);
        return shared && now - since < TURN_GRACE_MS;
      });
      merged.messages[id] = settled;
      const kept = new Set(settled.map((m) => m.id));
      list.forEach((m, i) => {
        const question = list[i - 1];
        if (question && !kept.has(m.id)) {
          abandoned.push({ questionId: question.id, id: m.id });
        }
      });
    }
    known = savedSoFar(merged, mine, known);
    return merged;
  };

  const persistStorage: PersistStorage<ChatHistory> = {
    getItem: (key) => {
      const adopted = account && !opened ? adoptOldKey(key, account.current()) : null;
      const raw = adopted ?? storage.getItem(key);
      shared = !isPromise(raw);
      return isPromise(raw) ? raw.then(parseSaved) : parseSaved(raw as string | null);
    },
    setItem: (key, { state, version }) => {
      if (isStreaming()) return;
      const empties = wiping;
      wiping = false;
      if (account) {
        const me = account.current();
        if (me !== owner || me !== account.saved()) return;
      }
      let next = state;
      if (shared && !empties) {
        const theirs = ours(parseSaved(storage.getItem(key) as string | null)?.state);
        unread = theirs?.unread;
        gone = capMarks(markRemovals(joinMarks(gone, theirs?.gone), known, state));
        next = mergeSavedChats(theirs, state, known, gone);
      }
      const saved: SavedChats = {
        ...pruneChatHistory(next.sessions, next.messages),
        ...(account && !empties ? { owner } : {}),
        ...(Object.keys(gone).length > 0 ? { gone } : {}),
        ...(unread ? { unread } : {}),
      };
      const text = serialize(saved, version);
      storage.setItem(key, text);
      // Con la cuota llena no se escribió: lo de acá sigue sin guardar, y si se diera por
      // guardado la próxima lectura lo pisaría con lo viejo.
      if (shared && storage.getItem(key) !== text) {
        wiping = empties;
        return;
      }
      known = state;
    },
    removeItem: (key) => storage.removeItem(key),
  };

  return { storage: persistStorage, read, own, wipe, supersede };
}
