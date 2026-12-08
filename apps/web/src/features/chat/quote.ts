/**
 * La cita de un mensaje: un pasaje de una respuesta que la persona eligió
 * para preguntar sobre él. Viaja dentro del texto, como una cita de markdown
 * antes de la pregunta (`> pasaje` + línea en blanco + pregunta): el backend
 * no tiene un campo aparte y el modelo la lee como lo que es.
 */

/** Lo más largo que puede ser una cita: la mitad de lo que admite un mensaje. */
export const QUOTE_MAX_LENGTH = 2000;

/** Lo más corto que vale citar: un clic suelto que marca una o dos letras no ofrece nada. */
export const QUOTE_MIN_LENGTH = 3;

/** Lo que muestran el chip y la burbuja de un vistazo. */
const SUMMARY_LENGTH = 60;

/**
 * Un pasaje como cita: los espacios y saltos colapsados en uno (una cita de
 * una línea, así la marca `> ` la cubre entera) y sin bordes. `null` si queda
 * muy corto o muy largo para citarlo.
 */
export function normalizeQuote(text: string): string | null {
  const quote = text.replace(/\s+/gu, " ").trim();
  if (quote.length < QUOTE_MIN_LENGTH || quote.length > QUOTE_MAX_LENGTH) return null;
  return quote;
}

/** El texto que sale: la cita como markdown y, después de una línea en blanco, la pregunta. */
export function withQuote(quote: string | null, text: string): string {
  return quote ? `> ${quote}\n\n${text}` : text;
}

/**
 * Separa la cita de un mensaje enviado: la primera línea `> …` seguida de una
 * línea en blanco. Un mensaje que la persona escribió empezando con `>` sin la
 * línea en blanco después queda como lo escribió.
 */
export function splitQuote(text: string): { quote: string | null; body: string } {
  const match = /^> ([^\n]+)\n\n([\s\S]*)$/u.exec(text);
  if (!match?.[1] || match[2] === undefined) return { quote: null, body: text };
  return { quote: match[1], body: match[2] };
}

/** La cita de un vistazo: sus primeros 60 caracteres y «…» si sigue. */
export function quoteSummary(quote: string): string {
  return quote.length > SUMMARY_LENGTH ? `${quote.slice(0, SUMMARY_LENGTH - 1).trimEnd()}…` : quote;
}
