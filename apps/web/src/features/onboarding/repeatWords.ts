/**
 * La repetición dicha en palabras, para el primer recordatorio: «todos los días», «cada
 * lunes», «los martes y jueves», «de lunes a viernes», «los fines de semana». Lo que no
 * entiende con seguridad («cada 15 días», «todos los lunes menos feriados») no lo inventa.
 */
const DAYS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"];
const CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

const DAY = "(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)";
const DAY_RANGE = new RegExp(
  `\\b(?:todos\\s+los\\s+dias,?\\s+)?de\\s+(${DAY})\\s+a\\s+(${DAY})\\b`,
);
const WORKDAYS = /\b(?:todos\s+)?los\s+dias\s+(?:habiles|de\s+semana)\b/;
const WEEKENDS = /\b(?:(?:todos\s+)?los\s+fines|cada\s+fin)\s+de\s+semana\b/;
const DAY_LIST = new RegExp(
  `\\b(?:(?:todos\\s+)?los|cada)\\s+(${DAY}(?:(?:\\s*,\\s*|\\s+y\\s+)(?:los\\s+)?${DAY})*)\\b`,
);
const DAILY = /\b(?:todos\s+los\s+dias|cada\s+dia|diariamente|a\s+diario)\b/;

/** Dice que se repite, de alguna forma. */
const SOME_REPEAT =
  /\b(?:cada|tod[oa]s\s+l[oa]s|dia\s+por\s+medio|semanalmente|mensualmente|diariamente|a\s+diario)\b/;
/** Con un final o una excepción, la regla corta diría otra cosa. */
const LIMITS = /\b(?:menos|excepto|salvo|hasta|durante|por\s+(?:un|una|dos|tres|\d+))\b/;

const weekly = (days: number[]) =>
  `RRULE:FREQ=WEEKLY;BYDAY=${CODES.filter((_, i) => days.includes(i)).join(",")}`;
const dayIndex = (word: string) => DAYS.indexOf(word.replace(/^(sabado|domingo)s$/, "$1"));

function ruleOf(text: string): { rule: string; found: RegExpExecArray } | null {
  const range = DAY_RANGE.exec(text);
  if (range) {
    const from = dayIndex(range[1] ?? "");
    const length = ((dayIndex(range[2] ?? "") - from + 7) % 7) + 1;
    return {
      rule: weekly(Array.from({ length }, (_, i) => (from + i) % 7)),
      found: range,
    };
  }
  const workdays = WORKDAYS.exec(text);
  if (workdays) return { rule: weekly([0, 1, 2, 3, 4]), found: workdays };
  const weekends = WEEKENDS.exec(text);
  if (weekends) return { rule: weekly([5, 6]), found: weekends };
  const list = DAY_LIST.exec(text);
  if (list) {
    const days = [...(list[1] ?? "").matchAll(new RegExp(DAY, "g"))].map((m) => dayIndex(m[0]));
    return { rule: weekly(days), found: list };
  }
  const daily = DAILY.exec(text);
  return daily ? { rule: "RRULE:FREQ=DAILY", found: daily } : null;
}

export type RepeatRead = {
  /** La línea `RRULE:…`, o `null` si no se repite o no se entendió. */
  rule: string | null;
  /** Dice que se repite, pero no se entendió cómo. */
  unread: boolean;
  /** El texto sin la parte entendida, para leerle el día y la hora. */
  rest: string;
};

export function readRepeat(input: string): RepeatRead {
  const text = input.normalize("NFC");
  // Sin tildes y en minúsculas, con el mismo largo: los índices valen para los dos.
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const read = LIMITS.test(plain) ? null : ruleOf(plain);
  if (!read) return { rule: null, unread: SOME_REPEAT.test(plain), rest: text };
  const { index } = read.found;
  const end = index + read.found[0].length;
  return { rule: read.rule, unread: false, rest: `${text.slice(0, index)} ${text.slice(end)}` };
}
