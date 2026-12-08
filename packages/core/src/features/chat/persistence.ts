import { createJSONStorage, type PersistStorage, type StateStorage } from "zustand/middleware";
import type { ChatSessionMeta, ChatUiMessage } from "./store";

/** Tope de sesiones recientes retenidas en disco por dispositivo. */
export const MAX_PERSISTED_SESSIONS = 30;

/** Tope de mensajes recientes retenidos en disco por sesión. */
export const MAX_PERSISTED_MESSAGES_PER_SESSION = 100;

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

function swallowPromise(result: unknown): void {
  if (result && typeof (result as PromiseLike<unknown>).then === "function") {
    void Promise.resolve(result).catch(() => {});
  }
}

/**
 * Envuelve un `StateStorage` para el store de chat:
 * - Saltea escrituras mientras `isStreaming()` es `true` (evita serializar y
 *   escribir todo el historial en cada token; se persiste al cerrar el stream).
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
 * Envuelve `createJSONStorage` para saltear también `JSON.stringify` en cada
 * token mientras `isStreaming()` es `true`.
 */
export function createChatPersistStorage<T>(
  base: StateStorage,
  isStreaming: () => boolean,
): PersistStorage<T> | undefined {
  const safeStorage = createChatStorage(base, isStreaming);
  const jsonStorage = createJSONStorage<T>(() => safeStorage);
  if (!jsonStorage) return undefined;
  return {
    getItem: (name) => jsonStorage.getItem(name),
    setItem: (name, value) => {
      if (isStreaming()) return;
      return jsonStorage.setItem(name, value);
    },
    removeItem: (name) => jsonStorage.removeItem(name),
  };
}
