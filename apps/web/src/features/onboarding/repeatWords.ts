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

/** Lo que sigue a «los días» y son fechas: «5 al 12», «5, 6 y 7 de enero». */
const SOME_DATES = `\\s+\\d{1,2}(?:\\s+al?\\s+\\d|(?:(?:\\s*,\\s*|\\s+y\\s+)\\d{1,2})*\\s+de\\s+${MONTH}\\b)`;

/** Dice que se repite, de alguna forma. «Cada uno» y «todas las cosas» no. */
const SOME_REPEAT = new RegExp(
  `\\bcada\\s+(?:${NUMBER}(?!\\s+de\\b)\\s+\\w|${PERIOD}\\b|${DAY}\\b|${PART}\\b|fin\\b|horas?\\b|tanto\\b|rato\\b)` +
    `|\\btod[oa]s\\s+l[oa]s\\s+(?:${PERIOD}|${DAY}|${PART}s?|fines|horas)\\b` +
    `|\\bpor\\s+(?:medio|${PERIOD})\\b|\\bfines\\s+de\\s+semana\\b` +
    "|\\b(?:seman|quincen|mensu|anu)almente\\b|\\bdiariamente\\b|\\ba\\s+diario\\b" +
    // «un martes sí y uno no», «día sí, día no».
    `|\\bsi(?:\\s*,\\s*|\\s+y\\s+)(?:un[oa]?|otr[oa]|${DAY}|${PERIOD})(?:\\s+${DAY})?\\s+no\\b` +
    // Sin coma, «día sí día no»: la misma palabra dos veces.
    `|\\b(?<which>${DAY}|${PERIOD})\\s+si\\s+(?:un[oa]?\\s+)?\\k<which>\\s+no\\b` +
    // «todos los 10», «los días 5»; no «todos los 10 finalistas» ni «los días 5 al 12 de enero».
    `|\\b(?:todos\\s+los|los\\s+dias(?!${SOME_DATES}))\\s+\\d{1,2}` +
    "(?=\\s*$|\\s*[^\\w\\s]|\\s+(?:al?|de|del|por|en)\\b)" +
    // «lunes y jueves», «lunes a viernes», «domingos»: no dice si es siempre.
    `|\\b${DAY}(?:\\s*,\\s*|\\s+(?:y|a)\\s+)(?:el\\s+)?${DAY}\\b|\\b(?:sabados|domingos)\\b`,
);

const HALF = "[ap](?:m\\b|\\.\\s?m\\b\\.?)";
const AM_PM = `\\d\\s*(?:hs?\\s+)?${HALF}`;
/** Una excepción; «las 9 menos cuarto» y «las 9 menos veinte pm» son la hora. */
const LESS = `menos(?!\\s+(?:cuarto\\b|(?:cinco|diez|quince|veinte|veinticinco|\\d{1,2})\\s*${HALF}))`;

/** «mañana», «hoy»: un comienzo que se lee entero. */
const SOON = "(?:hoy|manana|pasado)\\b";

/** Lo que, en el resto del texto, dice que la regla sola no alcanza. */
const NOT_WHOLE = [
  // Un salto, una excepción o un final.
  new RegExp(`\\b(?:${LESS}|excepto|salvo|hasta|durante|veces)\\b`),
  // Un comienzo que no es de estos días: «empezando el 5». «A partir de las 9» es la hora.
  new RegExp(`\\b(?:empezando|a\\s+partir)\\b(?!\\s+(?:de\\s+)?(?:${SOON}|las\\b))`),
  new RegExp(`\\bpor\\s+(?:medio|${NUMBER}|${PERIOD})\\b`),
  new RegExp(`\\b(?:est[ea]\\s+${PERIOD}|${PERIOD}\\s+que\\s+viene|${MONTH})\\b`),
  // Otros días.
  new RegExp(`\\b${DAY}\\b`),
  // Otra hora: «a las 9 y a las 21», «a las 9, 15 y 21», «a la mañana y a la noche». «9 y 30»
  // es una sola; «8 y 20» puede ser las dos cosas.
  new RegExp(`\\ba\\s+las?\\s+${NUMBER}\\b.*\\ba\\s+las?\\s+${NUMBER}\\b`),
  new RegExp(
    `(?:\\b${NUMBER}(?:[:.]\\d{2})?\\s*(?:hs?|horas)?|${AM_PM})\\s*(?:,|\\b[yo]\\b)\\s*(?:a\\s+)?(?:las?\\s+)?(?!(?:2[4-9]|[3-5]\\d)\\b)${NUMBER}\\b`,
  ),
  // «8 am 8 pm»; no «8 am a 8 pm».
  new RegExp(`${AM_PM}(?!\\s*(?:-|a\\b|hasta\\b)).*${AM_PM}`),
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
  `\\b(?:${LESS}|excepto|salvo|hasta)\\s+\\S+.*?` +
    `(?=(?<!\\b(?:la|pasado))\\s+(?:hoy|manana|pasado)\\b|\\s+(?:todos|cada|a\\s+las?|al\\s+mediodia|tipo|\\d{1,2}(?::\\d{2}|\\s*(?:hs?|[ap]\\.?m)))\\b|$)`,
);
/** «los lunes de 19 a 20 yoga»: sin la coma, «19 a 20 yoga» se lee como una cantidad. */
const HOURS_FIRST = new RegExp(
  "^(\\s+de\\s+\\d{1,2}\\s+a\\s+\\d{1,2})" +
    `(?=\\s+(?!(?:hs?|horas|[ap]\\.?\\s?m|al?|con|en|por|para|de\\s+la\\s+${PART})\\b)[^\\W\\d])`,
  "i",
);

/** «empezando mañana»: el día queda para leerlo; la palabra no va en el título. */
const STARTING = /\bempezando\s+(?=(?:hoy|mañana|pasado)\b)/i;

/** «a partir de las 20» es «desde las 20». */
const FROM_HOUR = new RegExp(`\\ba\\s+partir\\s+de(?=\\s+las\\s+${NUMBER}\\b)`, "i");
/** «antes de las 8 pm»: un tope, no la hora. */
export const BEFORE_HOUR = new RegExp(
  `\\bantes\\s+de\\s+las?\\s+${NUMBER}\\b(?:[:.]\\d{2})?(?:\\s*hs?\\b)?`,
  "i",
);

/** ¿Lo que rodea a la regla la deja como está? */
function isWhole(rule: string, before: string, after: string): boolean {
  if (PART_OF_SOMETHING.test(before) || OF_SOMETHING.test(after)) return false;
  // «los findes largos» son algunos.
  if (/^\s+largos?\b/.test(after)) return false;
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
  return {
    rule: read.rule,
    unread: false,
    rest: `${text.slice(0, index)} ${after}`.replace(STARTING, "").replace(FROM_HOUR, "desde"),
  };
}
