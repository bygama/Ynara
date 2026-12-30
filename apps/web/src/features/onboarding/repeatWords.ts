/**
 * La repetición dicha en palabras, para el primer recordatorio: «todos los días», «cada
 * lunes», «los martes y jueves», «de lunes a viernes», «los fines de semana». O la entiende
 * entera o no la entiende: un salto («cada lunes por medio»), un final («los lunes de marzo»),
 * dos horas por día o días sueltos («lunes y jueves») no se anotan a medias.
 */
const DAYS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"];
const CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

const DAY = "(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)";
const DAY_RANGE = new RegExp(
  `\\b(?:todos\\s+los\\s+dias,?\\s+)?de\\s+(${DAY})\\s+a\\s+(${DAY})\\b`,
);
const WORKDAYS = /\b(?:todos\s+)?los\s+dias\s+(?:habiles|de\s+semana)\b/;
const WEEKENDS =
  /\b(?:(?:todos\s+)?los\s+(?:fines\s+de\s+semana|findes)|cada\s+(?:fin\s+de\s+semana|finde))\b/;
const DAY_LIST = new RegExp(
  `\\b(?:(?:todos\\s+)?los|cada)\\s+(${DAY}(?:(?:\\s*,\\s*|\\s+y\\s+)(?:los\\s+|cada\\s+)?${DAY})*)\\b`,
);
const DAILY = /\b(?:todos\s+los\s+(?:santos\s+)?dias|cada\s+dia|diariamente|a\s+diario)\b/;

const PART = "(?:manana|tarde|noche|madrugada|mediodia|medianoche)";
const NUMBER =
  "(?:\\d{1,2}|una?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte)";
const MONTH =
  "(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre)";
const PERIOD = "(?:dias?|semanas?|quincenas?|mes(?:es)?|anos?)";

/** Dice que se repite, de alguna forma. «Cada uno» y «todas las cosas» no. */
const SOME_REPEAT = new RegExp(
  `\\bcada\\s+(?:${NUMBER}(?!\\s+de\\b)\\s+\\w|${PERIOD}\\b|${DAY}\\b|${PART}\\b|fin\\b|horas?\\b|tanto\\b|rato\\b)` +
    `|\\btod[oa]s\\s+l[oa]s\\s+(?:${PERIOD}|${DAY}|${PART}s?|fines|horas)\\b` +
    `|\\bpor\\s+(?:medio|${PERIOD})\\b|\\bfines\\s+de\\s+semana\\b` +
    "|\\b(?:seman|quincen|mensu|anu)almente\\b|\\bdiariamente\\b|\\ba\\s+diario\\b" +
    // «un martes sí y uno no», «día sí, día no».
    `|\\bsi(?:\\s*,\\s*|\\s+y\\s+)(?:un[oa]?|otr[oa]|${DAY}|${PERIOD})(?:\\s+${DAY})?\\s+no\\b` +
    // «todos los 10», «los días 5»; no «todos los 10 finalistas».
    "|\\b(?:todos\\s+los|los\\s+dias)\\s+\\d{1,2}(?=\\s*$|\\s*[^\\w\\s]|\\s+(?:al?|de|del|por|en)\\b)" +
    // «lunes y jueves», «lunes a viernes», «domingos»: no dice si es siempre.
    `|\\b${DAY}(?:\\s*,\\s*|\\s+(?:y|a)\\s+)(?:el\\s+)?${DAY}\\b|\\b(?:sabados|domingos)\\b`,
);

/** Lo que, en el resto del texto, dice que la regla sola no alcanza. */
const NOT_WHOLE = [
  // Un salto, una excepción, un comienzo o un final.
  /\b(?:menos(?!\s+cuarto)|excepto|salvo|empezando|a\s+partir|hasta|durante|veces)\b/,
  new RegExp(`\\bpor\\s+(?:medio|${NUMBER}|${PERIOD})\\b`),
  new RegExp(`\\b(?:est[ea]\\s+${PERIOD}|${PERIOD}\\s+que\\s+viene|${MONTH})\\b`),
  // Otros días.
  new RegExp(`\\b${DAY}\\b`),
  // Otra hora: «a las 9 y a las 21», «a las 9, 15 y 21», «a la mañana y a la noche». «9 y 30»
  // es una sola; «8 y 20» puede ser las dos cosas.
  new RegExp(`\\ba\\s+las?\\s+${NUMBER}\\b.*\\ba\\s+las?\\s+${NUMBER}\\b`),
  new RegExp(
    `\\b${NUMBER}(?:[:.]\\d{2})?\\s*(?:hs?|horas)?\\s*(?:,|\\b[yo]\\b)\\s*(?:a\\s+)?(?:las?\\s+)?(?!(?:2[4-9]|[3-5]\\d)\\b)${NUMBER}\\b`,
  ),
  new RegExp(`(?:,|\\b[yo]\\b)\\s*(?:(?:al?|de|por|en)\\s+)?(?:la\\s+)?${PART}\\b`),
];

/** «la clase de los lunes», «para los lunes»: los días son parte de otra cosa. */
const PART_OF_SOMETHING = /\b(?:del?|para|con|entre|sobre|a)\s+$/;
/** Lo que puede venir después de los días sin cambiar qué días son: «los lunes con Ana». */
const AFTER_DAYS = new RegExp(
  `^\\s*(?:$|[^\\w\\s]|\\d|(?:al?|por|en|con|desde)\\b|de\\s+(?:las?\\s+)?(?:\\d|${PART}\\b))`,
);
/** «los lunes de cine», «todos los días de enero»; no «de 10 a 12» ni «de la noche». */
const OF_SOMETHING = new RegExp(`^\\s+del?\\b(?!\\s+(?:las?\\s+)?(?:\\d|${PART}\\b))`);

/** «menos el domingo», «hasta el 15 de marzo»: ese día no es cuándo. La hora que sigue, sí. */
const EXCEPTION = new RegExp(
  "\\b(?:menos(?!\\s+cuarto)|excepto|salvo|hasta)\\b.*?" +
    `(?=\\s+(?:a\\s+las?|al\\s+mediodia|tipo|\\d{1,2}(?::\\d{2}|\\s*(?:hs?|[ap]\\.?m)))\\b|$)`,
);
/** «los lunes de 19 a 20 yoga»: sin la coma, «19 a 20 yoga» se lee como una cantidad. */
const HOURS_FIRST = /^(\s+de\s+\d{1,2}\s+a\s+\d{1,2})(?=\s+[^\W\d])/;

/** ¿Lo que rodea a la regla la deja como está? */
function isWhole(rule: string, before: string, after: string): boolean {
  if (PART_OF_SOMETHING.test(before) || OF_SOMETHING.test(after)) return false;
  // «los sábados culturales» no son los sábados. Al principio («los lunes gimnasio») sí.
  if (rule !== DAILY_RULE && before.trim() !== "" && !AFTER_DAYS.test(after)) return false;
  const rest = `${before} ${after}`;
  return !SOME_REPEAT.test(rest) && !NOT_WHOLE.some((pattern) => pattern.test(rest));
}

const DAILY_RULE = "RRULE:FREQ=DAILY";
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
  return daily ? { rule: DAILY_RULE, found: daily } : null;
}

export type RepeatRead = {
  /** La línea `RRULE:…`, o `null` si no se repite o no se entendió. */
  rule: string | null;
  /** Dice que se repite, pero no se entendió cómo. */
  unread: boolean;
  /** El texto para leerle el día y la hora: sin la parte entendida ni las excepciones. */
  rest: string;
};

export function readRepeat(input: string): RepeatRead {
  const text = input.normalize("NFC");
  // Sin tildes y en minúsculas, con el mismo largo: los índices valen para los dos.
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const read = ruleOf(plain);
  const unreadable = (): RepeatRead => {
    const not = EXCEPTION.exec(plain);
    const rest = not ? text.slice(0, not.index) + text.slice(not.index + not[0].length) : text;
    return { rule: null, unread: true, rest };
  };
  if (!read) {
    return SOME_REPEAT.test(plain) ? unreadable() : { rule: null, unread: false, rest: text };
  }
  const { index } = read.found;
  const end = index + read.found[0].length;
  if (!isWhole(read.rule, plain.slice(0, index), plain.slice(end))) return unreadable();
  const after = text.slice(end).replace(HOURS_FIRST, "$1,");
  return { rule: read.rule, unread: false, rest: `${text.slice(0, index)} ${after}` };
}
