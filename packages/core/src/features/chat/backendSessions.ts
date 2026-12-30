import { create } from "zustand";
import {
  type PersistStorage,
  persist,
  type StateStorage,
  type StorageValue,
} from "zustand/middleware";
import { type ChatAccount, isPromise } from "./persistence";

/**
 * Mapeo `localSessionId → backendSessionId` (reconcile cliente→chat), compartido
 * web + mobile (ADR-016). El storage del `persist` se inyecta: web pasa uno sobre
 * localStorage, mobile uno sobre AsyncStorage.
 *
 * El store de chat (core) genera un UUID en el cliente para rutear/agrupar
 * mensajes. Ese id NUNCA existe server-side: el backend solo crea una `ChatSession`
 * cuando el request manda `session_id: null`, y devuelve 404 para cualquier id que
 * no insertó él (`_sessions.py:resolve_chat_session`). Por eso:
 *
 *  1. El PRIMER turno de una sesión manda `session_id: null` → el backend crea la
 *     sesión y devuelve su id real en el evento `done` del stream.
 *  2. El cliente adopta ese id (`setBackendSessionId`) y lo reusa en los turnos
 *     siguientes (`getBackendSessionId`), encadenando la conversación. Sin esto el
 *     2do turno volvería a crear sesión (memoria/historial fragmentados); en mobile
 *     —que mandaba el id local— el backend 404eaba el turno entero.
 *
 * El id local sigue siendo la fuente de verdad para la URL/el store de chat; este
 * mapeo es solo "qué `session_id` mando al backend".
 */

type BackendSessionState = {
  /** localSessionId → backendSessionId (id real confirmado por el backend). */
  byLocalId: Record<string, string>;
};

type BackendSessionActions = {
  /** Adopta el id real que el backend devolvió en `done` para una sesión local. */
  setBackendSessionId: (localSessionId: string, backendSessionId: string) => void;
  /** id real del backend para una sesión local, o null si aún no se confirmó. */
  getBackendSessionId: (localSessionId: string) => string | null;
  /** Olvida el mapeo de una sesión local (al borrarla del dispositivo). */
  forgetBackendSessionId: (localSessionId: string) => void;
  reset: () => void;
};

const initialState: BackendSessionState = { byLocalId: {} };

type ByLocalId = BackendSessionState["byLocalId"];

/** Lo guardado con lo que cambió acá desde `known`: otra pestaña también anota las suyas. */
function unite(saved: ByLocalId, mine: ByLocalId, known: ByLocalId): ByLocalId {
  const out = { ...saved };
  for (const id of Object.keys(known)) if (!(id in mine)) delete out[id];
  for (const [id, backendId] of Object.entries(mine)) {
    if (backendId !== known[id]) out[id] = backendId;
  }
  return out;
}

type SavedSessions = BackendSessionState & { owner?: string | null };
type Saved = StorageValue<SavedSessions> | null;

function parse(raw: string | null): Saved {
  try {
    return raw === null ? null : (JSON.parse(raw) as Saved);
  } catch {
    return null;
  }
}

/**
 * Como las charlas (`createChatPersistence`): con un storage sincrónico (web, varias
 * pestañas) cada escritura se une a lo guardado; uno asincrónico lo escribe una sola app.
 * Con `account`, lo guardado lleva su dueño, y con la cuenta cambiada no se escribe. Lo de
 * antes de que lo llevara vale igual: son ids opacos, y sin su charla no dicen nada.
 */
function createSharedStorage(base: StateStorage, account?: ChatAccount) {
  let known: ByLocalId = {};
  let shared = true;
  let owner: string | null | undefined;
  const ours = (saved: Partial<SavedSessions> | null | undefined): ByLocalId =>
    account && saved?.owner !== undefined && saved.owner !== owner ? {} : (saved?.byLocalId ?? {});
  const storage: PersistStorage<BackendSessionState> = {
    getItem: (name) => {
      const raw = base.getItem(name);
      shared = !isPromise(raw);
      return isPromise(raw) ? raw.then(parse) : parse(raw as string | null);
    },
    setItem: (name, { state, version }) => {
      if (account) {
        const me = account.current();
        if (me !== owner || me !== account.saved()) return;
      }
      const mine = state.byLocalId;
      // Vaciarlo (`reset`) vacía también lo que esta pestaña no vio.
      const alone = !shared || mine === initialState.byLocalId;
      const saved = alone ? null : parse(base.getItem(name) as string | null);
      const byLocalId = alone ? mine : unite(ours(saved?.state), mine, known);
      const text = JSON.stringify({
        state: { byLocalId, ...(account ? { owner } : {}) },
        version,
      });
      const written = base.setItem(name, text);
      // Con la cuota llena no se escribió: lo de acá sigue sin guardar.
      if (shared && base.getItem(name) === text) known = mine;
      return written;
    },
    removeItem: (name) => base.removeItem(name),
  };
  /** Lo que queda en memoria al leer. */
  const read = (value: unknown, current: ByLocalId): ByLocalId => {
    const me = account?.current();
    const changed = owner !== undefined && me !== owner;
    if (changed) known = {};
    owner = me;
    const saved = ours(value as Partial<SavedSessions> | undefined);
    const byLocalId = unite(saved, changed ? {} : current, known);
    known = saved;
    return byLocalId;
  };
  return { storage, read };
}

/**
 * Crea el store de mapeo sobre el `storage` provisto. Cada app lo instancia una
 * vez con el storage de su plataforma (misma clave de persist; los namespaces
 * quedan separados por backend de storage).
 */
export function createBackendSessionStore(storage: StateStorage, account?: ChatAccount) {
  const shared = createSharedStorage(storage, account);
  return create<BackendSessionState & BackendSessionActions>()(
    persist(
      (set, get) => ({
        ...initialState,

        setBackendSessionId: (localSessionId, backendSessionId) =>
          set((s) => {
            // Idempotente: si ya está mapeado al mismo id, no re-render.
            if (s.byLocalId[localSessionId] === backendSessionId) return s;
            return { byLocalId: { ...s.byLocalId, [localSessionId]: backendSessionId } };
          }),

        getBackendSessionId: (localSessionId) => get().byLocalId[localSessionId] ?? null,

        forgetBackendSessionId: (localSessionId) =>
          set((s) => {
            if (!(localSessionId in s.byLocalId)) return s;
            const { [localSessionId]: _gone, ...byLocalId } = s.byLocalId;
            return { byLocalId };
          }),

        reset: () => set(initialState),
      }),
      {
        name: "ynara.chat.backendSessions",
        storage: shared.storage,
        merge: (saved, current) => ({
          ...current,
          byLocalId: shared.read(saved, current.byLocalId),
        }),
      },
    ),
  );
}
