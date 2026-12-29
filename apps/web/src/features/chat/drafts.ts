import { clientStorage } from "@/lib/clientStorage";

/**
 * Borradores del campo de escritura, uno por conversación: lo que la persona
 * escribió y no mandó sobrevive a cambiar de conversación y a recargar.
 * Viven solo en este navegador (`localStorage`), en una sola entrada, y se
 * podan al leer y al escribir: los de más de una semana y, pasado el tope, los
 * más viejos. Mandar o vaciar el campo borra el de esa conversación; cerrar la
 * sesión los borra todos (`clearWebSession`), porque son contenido del usuario.
 */

export const DRAFTS_KEY = "ynara.chat.drafts";

/** Una semana: un borrador más viejo no se ofrece de vuelta. */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Cuántos borradores se guardan como mucho; pasado el tope se van los más viejos. */
export const DRAFT_LIMIT = 50;

/**
 * El borrador del inicio del chat, donde todavía no hay conversación. Uno por cuenta: el id
 * de una charla no se repite, pero este sí, y no puede aparecerle a quien entre después.
 */
export function homeDraftKey(userId: string | null): string {
  return `inicio:${userId}`;
}

type Draft = { text: string; savedAt: number };
type Drafts = Record<string, Draft>;

function isDraft(value: unknown): value is Draft {
  if (typeof value !== "object" || value === null) return false;
  const draft = value as Partial<Draft>;
  return typeof draft.text === "string" && typeof draft.savedAt === "number";
}

/** Saca los vencidos, los vacíos y, pasado el tope, los más viejos. */
function prune(drafts: Drafts, now: number): Drafts {
  const kept = Object.entries(drafts)
    .filter(([, d]) => d.text.trim() !== "" && now - d.savedAt <= DRAFT_TTL_MS)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, DRAFT_LIMIT);
  return Object.fromEntries(kept);
}

function readAll(now: number): Drafts {
  const raw = clientStorage.getItem(DRAFTS_KEY);
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const valid = Object.entries(parsed).filter((entry): entry is [string, Draft] =>
      isDraft(entry[1]),
    );
    return prune(Object.fromEntries(valid), now);
  } catch {
    return {};
  }
}

function writeAll(drafts: Drafts): void {
  if (Object.keys(drafts).length === 0) clientStorage.removeItem(DRAFTS_KEY);
  else clientStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  notify();
}

/**
 * Aviso de que un borrador se escribió o se borró, para las listas que marcan
 * «Borrador» (`useDraftIds`): al cambiar de conversación el campo guarda lo
 * pendiente cuando ya se desmontó, y la lista tiene que enterarse sin esperar
 * otro render.
 */
const listeners = new Set<() => void>();
let version = 0;
let cached: { version: number; ids: ReadonlySet<string> } | null = null;
const NONE: ReadonlySet<string> = new Set();

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** Para `useSyncExternalStore`: se suscribe al aviso. */
export function subscribeToDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Las conversaciones con un borrador vigente; la misma referencia mientras nada cambie. */
export function draftIds(now = Date.now()): ReadonlySet<string> {
  if (cached?.version !== version) cached = { version, ids: new Set(Object.keys(readAll(now))) };
  return cached.ids;
}

/** Lo que se ve en el server: ningún borrador (viven en el navegador). */
export function noDraftIds(): ReadonlySet<string> {
  return NONE;
}

/**
 * Conversaciones borradas en esta pestaña: su borrador ya no se vuelve a
 * escribir, aunque el campo, al desmontarse después del borrado, intente
 * guardar lo pendiente. Los ids no se reusan, así que alcanza con recordarlos.
 */
const discarded = new Set<string>();

/** El borrador de la conversación, o `""` si no hay (o venció). */
export function readDraft(sessionId: string, now = Date.now()): string {
  return readAll(now)[sessionId]?.text ?? "";
}

/** Guarda lo escrito; un texto en blanco borra el borrador. */
export function saveDraft(sessionId: string, text: string, now = Date.now()): void {
  if (discarded.has(sessionId) && text.trim() !== "") return;
  const drafts = readAll(now);
  if (text.trim() === "") delete drafts[sessionId];
  else drafts[sessionId] = { text, savedAt: now };
  writeAll(prune(drafts, now));
}

/** Borra el borrador de una conversación (al mandar). */
export function clearDraft(sessionId: string): void {
  saveDraft(sessionId, "");
}

/** Borra el borrador de una conversación borrada, y no lo deja volver. */
export function discardDraft(sessionId: string): void {
  discarded.add(sessionId);
  clearDraft(sessionId);
}

/** Borra todos los borradores (al cerrar la sesión). */
export function clearAllDrafts(): void {
  clientStorage.removeItem(DRAFTS_KEY);
  notify();
}
