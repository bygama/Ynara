import { plainText } from "./plainText";
import { splitQuote } from "./quote";
import type { ChatUiMessage } from "./store";

const DAY = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "long", year: "numeric" });

/**
 * Una charla como texto para compartir o guardar: el título, y lo que dijo cada quien. Va
 * solo lo que se lee en el hilo: ni el razonamiento, ni los recuerdos que Ynara tuvo a
 * mano, ni lo que no llegó a responder.
 */
export function transcript(title: string, messages: readonly ChatUiMessage[]): string {
  const said = messages.filter((m) => m.text.trim() !== "" && m.status !== "degraded");
  const from = said[0]?.at;
  const lines = said.map((m) => {
    if (m.role === "assistant") return `Ynara: ${plainText(m.text)}`;
    const { quote, body } = splitQuote(m.text);
    return `Vos: ${quote ? `«${quote}» ` : ""}${body.trim()}`;
  });
  return [from === undefined ? title : `${title}\n${DAY.format(from)}`, ...lines].join("\n\n");
}
