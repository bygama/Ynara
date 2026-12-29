import { plainText } from "./plainText";
import { conversationTitle } from "./sessionTitle";
import type { ChatSessionMeta, ChatUiMessage } from "./store";

/** Un mensaje que coincide: el pedazo de texto alrededor de lo buscado, en tres partes. */
export type SearchHit = {
  messageId: string;
  role: ChatUiMessage["role"];
  before: string;
  match: string;
  after: string;
};

export type SearchResult = {
  session: ChatSessionMeta;
  title: string;
  /** Vacío si solo coincide el título. */
  hits: SearchHit[];
};

/** Cuántos mensajes se muestran de cada charla, los más nuevos primero. */
const HITS_PER_CHAT = 3;

/** Desde cuántas letras se busca adentro de los mensajes. */
export const MIN_QUERY = 2;

/** Cuánto texto se ve antes y después de lo encontrado. */
const AROUND = 36;

/**
 * Sin tildes ni mayúsculas, con el mismo largo que el original: la posición de lo
 * encontrado sirve para cortar el texto que se muestra.
 */
function fold(text: string): string {
  let folded = "";
  for (const char of text) {
    const bare = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    folded += bare.length === char.length ? bare : char;
  }
  return folded;
}

function hitOf(message: ChatUiMessage, query: string): SearchHit | null {
  const text = plainText(message.text).replace(/\s+/g, " ").normalize("NFC");
  const at = fold(text).indexOf(query);
  if (at === -1) return null;
  const end = at + query.length;
  const from = Math.max(0, at - AROUND);
  const to = Math.min(text.length, end + AROUND * 2);
  return {
    messageId: message.id,
    role: message.role,
    before: `${from > 0 ? "…" : ""}${text.slice(from, at)}`,
    match: text.slice(at, end),
    after: `${text.slice(end, to)}${to < text.length ? "…" : ""}`,
  };
}

/**
 * Busca en las charlas guardadas en este dispositivo, por título y por lo que se dijo,
 * la más reciente primero. No sale nada a la red.
 */
export function searchChats(
  sessions: readonly ChatSessionMeta[],
  messages: Record<string, ChatUiMessage[]>,
  text: string,
): SearchResult[] {
  const query = fold(text.replace(/\s+/g, " ").trim().normalize("NFC"));
  if (query.length < MIN_QUERY) return [];
  const results: SearchResult[] = [];
  for (const session of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const list = messages[session.id] ?? [];
    const title = conversationTitle(session, list) ?? "Charla";
    const hits: SearchHit[] = [];
    for (let i = list.length - 1; i >= 0 && hits.length < HITS_PER_CHAT; i -= 1) {
      const message = list[i];
      const hit = message ? hitOf(message, query) : null;
      if (hit) hits.push(hit);
    }
    if (hits.length > 0 || fold(title.normalize("NFC")).includes(query)) {
      results.push({ session, title, hits });
    }
  }
  return results;
}
