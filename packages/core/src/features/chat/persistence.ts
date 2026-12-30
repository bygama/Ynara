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
 * Cuánto puede llevar abierto un turno de otra pestaña antes de darlo por muerto. Una
 * que se cierra lo deja asentado al irse; esto cubre a la que no pudo (el sistema la mató).
 */
export const TURN_GRACE_MS = 3 * 60 * 1000;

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

type SavedChats = ChatHistory & { owner?: string | null; gone?: RemovalMarks };

const isPromise = (value: unknown): value is Promise<string | null> =>
  typeof (value as PromiseLike<unknown> | null)?.then === "function";

function parseSaved(raw: string | null): StorageValue<SavedChats> | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as StorageValue<SavedChats>;
  } catch {
    return null;
  }
}

/**
 * Cómo se guarda y se lee el historial del store de chat. Mientras `isStreaming()` es
 * `true` no se escribe ni se serializa nada.
 *
 * Con un storage sincrónico (web) lo comparten todas las pestañas: cada escritura relee lo
 * guardado y lo une con lo de acá (`mergeSavedChats`), así ninguna pisa a otra. Uno
 * asincrónico (mobile) lo escribe una sola app: se escribe lo que hay en memoria.
 *
 * Con `account`, lo guardado lleva su dueño: lo de otra cuenta ni se lee ni se queda en
 * memoria, y con la cuenta cambiada no se escribe. Lo guardado antes de que hubiera dueño
 * se adopta solo al abrir la app con una sesión abierta: cerrar la sesión siempre vació las
 * charlas, así que es de ella. Sin sesión no se sabe de quién es, y se borra.
 */
export function createChatPersistence(
  base: StateStorage,
  isStreaming: () => boolean,
  account?: ChatAccount,
) {
  const storage = createChatStorage(base, isStreaming);
  let name = "";
  let shared = true;
  let opened = false;
  let owner: string | null = null;
  let adoptsUnowned = false;
  let known = NO_CHATS;
  let gone: RemovalMarks = {};
  // Los mensajes de los turnos que se abrieron acá: nadie más los da por muertos.
  const own = new Set<string>();
  // Los lugares vacíos de turnos que se dieron por muertos acá y siguen en lo guardado (la
  // otra pestaña todavía puede terminarlos): se sacan cuando su pregunta sale otra vez.
  let abandoned: { sessionId: string; questionId: string; id: string }[] = [];
  let wiping = false;

  /** Olvida todo: la próxima escritura vacía lo guardado en vez de unirse a ello. */
  const wipe = () => {
    known = NO_CHATS;
    gone = {};
    own.clear();
    wiping = true;
  };

  const ours = (saved: SavedChats | undefined): SavedChats | undefined => {
    if (!account || !saved) return saved;
    if (saved.owner === undefined) return owner === null || adoptsUnowned ? saved : undefined;
    return saved.owner === owner ? saved : undefined;
  };

  /** Lo que queda en memoria al leer: al abrir la app o cuando otra pestaña escribió. */
  const read = (value: unknown, current: ChatHistory): ChatHistory => {
    let saved = value as SavedChats | undefined;
    let mine: ChatHistory = { sessions: current.sessions, messages: current.messages };
    if (account) {
      const me = account.current();
      if (opened && me !== owner) {
        mine = NO_CHATS;
        known = NO_CHATS;
        gone = {};
        own.clear();
        adoptsUnowned = false;
      }
      if (!opened && saved && saved.owner === undefined) {
        if (me === null) {
          storage.removeItem(name);
          saved = undefined;
        } else adoptsUnowned = true;
      }
      owner = me;
    }
    opened = true;
    const theirs = ours(saved);
    gone = joinMarks(gone, theirs?.gone);
    const merged = mergeSavedChats(theirs, mine, known, gone);
    const now = Date.now();
    abandoned = [];
    for (const [id, list] of Object.entries(merged.messages)) {
      if (!list.some(isInFlight)) continue;
      const touched = merged.sessions[id]?.updatedAt ?? 0;
      const settled = settleInterrupted(list, (m) => {
        if (own.has(m.id)) return true;
        const since = m.role === "user" ? Math.max(m.at ?? 0, touched) : (m.at ?? 0);
        return shared && now - since < TURN_GRACE_MS;
      });
      merged.messages[id] = settled;
      const kept = new Set(settled.map((m) => m.id));
      list.forEach((m, i) => {
        const question = list[i - 1];
        if (question && !kept.has(m.id)) {
          abandoned.push({ sessionId: id, questionId: question.id, id: m.id });
        }
      });
    }
    known = savedSoFar(merged, mine, known);
    return merged;
  };

  const persistStorage: PersistStorage<ChatHistory> = {
    getItem: (key) => {
      name = key;
      const raw = storage.getItem(key);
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
        gone = capMarks(markRemovals(joinMarks(gone, theirs?.gone), known, state));
        for (const { sessionId, questionId, id } of abandoned) {
          const find = (h: ChatHistory) => h.messages[sessionId]?.find((m) => m.id === questionId);
          if (find(state) !== find(known)) gone[id] = Date.now();
        }
        next = mergeSavedChats(theirs, state, known, gone);
      }
      known = state;
      const saved: SavedChats = {
        ...pruneChatHistory(next.sessions, next.messages),
        ...(account && !empties ? { owner } : {}),
        ...(Object.keys(gone).length > 0 ? { gone } : {}),
      };
      storage.setItem(key, JSON.stringify({ state: saved, version }));
    },
    removeItem: (key) => storage.removeItem(key),
  };

  return { storage: persistStorage, read, own, wipe };
}
