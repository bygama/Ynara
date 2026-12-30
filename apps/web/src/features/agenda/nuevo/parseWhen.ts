import { addDays, capitalize, MIN_MS, startOfDay } from "./time";

/**
 * Alta de eventos en lenguaje natural, en el cliente (plan del 12/12, «Se queda en
 * el cliente»; demo `brain.js → parseWhen`). Entiende «dentista mañana 19 hs»,
 * «dentista el 15/3 de 10 a 12», «llamar en 2 horas». No crea nada: la Agenda muestra
 * la vista previa y la persona confirma. Ante la duda no lee: una fecha inventada es
 * peor que ninguna.
 */

/** Minúsculas y sin tildes, con el mismo largo que el texto en NFC (los índices coinciden). */
function norm(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const NUM: Record<string, number> = {
  un: 1,
  una: 1,
  uno: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  quince: 15,
  veinte: 20,
  veinticinco: 25,
  treinta: 30,
  cuarenta: 40,
};
const toNum = (word = "") => NUM[word] ?? Number(word);

const DOW = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** Sin hora, la de la parte del día (en minutos desde las 00:00; 24 h es el día siguiente). */
const PART_AT: Record<string, number> = {
  manana: 9 * 60,
  mediodia: 12 * 60,
  tarde: 16 * 60,
  noche: 21 * 60,
  madrugada: 6 * 60,
  medianoche: 24 * 60,
};

// ── Piezas de las expresiones (sobre el texto ya sin tildes) ──
const DAY = DOW.join("|");
const PART = "manana|tarde|noche|madrugada";
/** Los conectores que se van del título junto con el día: «para el», «del», «antes del». */
const PRE = "(?:(?:para|desde|hasta|antes|a\\s+partir)\\s+)?(?:(?:del?|el|al|este)\\s+)?";
const START = "(?<![\\w/.,:$-])";
const MONTH =
  "enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre|" +
  "ene|feb|mar|abr|may|jun|jul|ago|sept?|(?<=de\\s)set|oct|nov|dic";
const COUNT = "[1-9]\\d{0,2}|una?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte";
/** «2 horas», «una hora y media», «1 h 15 min», «media hora», «45 minutos». Lo lee `spanMin`. */
const SPAN =
  `(?:(media\\s+hora)|(hora\\s+y\\s+media)|(${COUNT})\\s*(?:horas?|hs?)\\b` +
  `(?:\\s+y\\s+(media|cuarto)\\b|\\s+(?:y\\s+)?(\\d{1,2})\\s*min(?:utos?)?\\b)?` +
  `|(${COUNT}|treinta|cuarenta)\\s*min(?:utos?|s)?\\b)`;
const HOUR = "\\d{1,2}|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce";
/** Una hora que no puede ser otra cosa por el número: de 0 a 23. */
const HOUR_24 = "[01]?\\d|2[0-3]";
const AT = "(?:a\\s+eso\\s+de\\s+las?|a\\s+las?|tipo(?:\\s+las?)?|para\\s+las?|desde\\s+las?)";
const MINS = "(?:\\s+y\\s+(media|cuarto|\\d{2})\\b|\\s+(menos\\s+cuarto)\\b)?";
/** «2 hs de grabación» es cuánto, no cuándo; «2 hs de la tarde» sí es una hora. */
const NOT_OF = `(?!\\s+de\\s+(?!la\\s+(?:${PART})\\b))`;
/** Después de unos números sueltos: nada, puntuación o algo que no sea lo que cuentan. */
const FREE =
  "(?=\\s*$|\\s*[^\\w\\s]|\\s+(?:\\d|(?:a|al|con|en|por|para|el|este|hoy|manana|pasado|proximo|" +
  `${DAY})\\b))`;

const SPAN_FOR = new RegExp(`\\b(?:por|durante)\\s+${SPAN}`);
const SPAN_IN = new RegExp(`\\b(?:hoy\\s+)?(?:en|dentro\\s+de)\\s+${SPAN}`);
const DAYS_IN = new RegExp(
  `\\b(?:en|dentro\\s+de)\\s+(${COUNT})\\s+(dias?|semanas?)\\b(?!\\s+habiles)`,
);
/** «del 10 al 15 de marzo», «los días 5 y 6 de enero»: varios días, no entran en un momento. */
const SEVERAL_DAYS = new RegExp(
  `\\b(?:del?|entre(?:\\s+el)?|dias)\\s+\\d{1,2}(?:\\s+de\\s+(?:${MONTH})|[/-]\\d{1,2})?` +
    `\\s+(?:al?|y)(?:\\s+el)?\\s+\\d{1,2}(?:\\s+de\\s+(?:${MONTH})\\b|[/-]\\d{1,2})` +
    `|\\bdel\\s+\\d{1,2}(?:\\s+de\\s+(?:${MONTH}))?\\s+al\\s+\\d{1,2}\\b`,
);
const DATE_PRE = `${START}(?<pre>${PRE}(?:(?:${DAY}),?\\s+)?(?:dia\\s+)?)`;
/** «el 3/4», «viernes 3/4»: con esto adelante, es una fecha y no una cantidad. */
const DATE_SURE = new RegExp(`\\b(?:el|al|del|este|dia|${DAY}),?\\s+$`);
const NAMED_DATE = new RegExp(
  `${DATE_PRE}(?<d>\\d{1,2}|primero)(?:ro|[°º])?(?:\\s+de\\s+|\\s+|[/-])(?<month>${MONTH})\\b\\.?` +
    // «25 de Mayo 1200» es una dirección.
    "(?:,?\\s+(?:del?\\s+)?(?<y>20\\d{2})\\b|[/-](?<y2>\\d{4}|\\d{2})\\b)?(?!\\s+\\d{3,})",
  "g",
);
const NUMERIC_DATE = new RegExp(
  `${DATE_PRE}(?<d>\\d{1,2})(?<sep>[/-]|\\s+del\\s+)(?<m>\\d{1,2})` +
    "(?:[/-](?<y>\\d{4}|\\d{2})|\\s+del?\\s+(?<y2>20\\d{2})\\b)?(?![\\w/-]|[.,:]\\d|\\s*%)",
  "g",
);
/** Lo que, justo antes de los números, dice que no son una fecha: «capítulo 3/4», «calle 9 de Julio». */
const NOT_DATE_BEFORE =
  /\b(?:cap(?:itulos?)?|pag(?:inas?)?|parte|episodios?|unidad(?:es)?|ejercicios?|temporada|tomos?|cuotas?|pasos?|talles?|niveles|nivel|compas|numeros?|puntos?|hojas?|calle|avenida|av|plaza|estacion|escuela|barrio|los|las|cumple(?:anos)?\s+de)\.?\s+$/;
/** «1/2 kilo», «3/4 de asado»: una fracción. */
const FRACTION_AFTER =
  /^\s+(?:de\s+\D|(?:kilos?|kg|k|litros?|l|tazas?|docenas?|pulgadas?|cucharad\w*|vasos?|hora)\b)/;

const CLOCK = `(${HOUR})(?:[:.](\\d{2})|\\s+y\\s+(media|cuarto))?`;
/** «am», «p.m.»; pegado o no al número. */
const AM_PM = "([ap])(?:m\\b|\\.\\s?m\\b\\.?)";
const RANGE_PART = `(?:\\s+de\\s+la\\s+(${PART})|\\s*${AM_PM})?`;
const RANGE = new RegExp(
  `(?<![\\w/:.,-])(?:(?:de|desde|a)\\s+)?(?:las?\\s+)?${CLOCK}(?:\\s*hs?)?${RANGE_PART}` +
    `(?:\\s+(?:a|hasta)\\s+(?:las?\\s+)?|\\s*-\\s*)${CLOCK}(?:\\s*(?:hs|h|horas))?` +
    `${RANGE_PART}(?![\\w/:]|[.,]\\d)`,
  "g",
);
/** «entre 8 y 9 pm», con los mismos grupos que `RANGE`. Sin «pm» o «de la noche» no se lee. */
const BETWEEN = new RegExp(
  `${START}entre\\s+(?:las?\\s+)?${CLOCK}(?:\\s*hs?)?${RANGE_PART}\\s+y\\s+(?:las?\\s+)?${CLOCK}${RANGE_PART}`,
  "g",
);
const RANGE_SURE = new RegExp(
  `\\blas?\\s|:|\\d\\s*(?:hs?|horas)$|\\b(?:${PART})$|\\d\\s*${AM_PM}(?:\\s|$)`,
);
const RANGE_FREE = new RegExp(`^${FREE}`);

const OF = "(?:(?:cerca|alrededor)\\s+)?de\\s+";
/** «8 am», «8 hs pm», «a las 7:30 p.m.», «7 y media am», «a las nueve menos diez pm». */
const HOUR_AM_PM = new RegExp(
  `${START}(?:(?<at>${AT}|(?:${OF})?las?)\\s+|${OF})?(?<h>${HOUR})` +
    `(?:[:.](?<mm>\\d{2})|\\s+(?<sign>y|menos)\\s+(?<extra>[a-z]+\\b(?:\\s+y\\s+[a-z]+\\b)?|\\d{1,2}))?(?:\\s*hs?\\b)?\\s*${AM_PM}`,
  "g",
);
/** El «pm» de «13:30 pm» y de «17 hs pm». */
const THEN_AM_PM = new RegExp(`^\\s*${AM_PM}`);
/** Lo que, justo antes de «9 pm», la hace dudosa: «8 o», «antes de las», «hasta», «canal». */
const AM_PM_DOUBT = new RegExp(
  `(?:\\b(?:${HOUR})(?:\\s*hs?|[:.]\\d{2}|\\s+y\\s+(?:media|cuarto))?\\s+(?:y|o|menos)\\s+(?:a\\s+)?` +
    "|\\b(?:antes|despues|partir|pasadas|hasta|sobre|entre|cada)\\s+(?:de\\s+)?" +
    "|\\b(?:sala|aula|piso|canal|radio)\\s+)" +
    "(?:las?\\s+)?$",
);
const DIGITAL = new RegExp(
  `${START}(?<!(?:\\$|\\busd)\\s*)(?:(${AT}|las?)\\s+)?(\\d{1,2})([:.])(\\d{2})(?:\\s*(?:hs|h|horas)\\b)?` +
    "(?![\\w%]|[.:,]\\d|\\s*(?:pesos|dolares|usd|euros|kg|kilos|km|litros)\\b)",
);
const SPOKEN = new RegExp(`\\b${AT}\\s+(${HOUR})${MINS}(?:\\s*(?:hs|h|horas))?\\b`);
const HOUR_WORD = "dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce";
const BARE_PRE = `(?<!\\b(?:de|cada|hace|unas|otras|en)\\s+)${START}(?:(?:(?:de|a|para|desde)\\s+)?las?\\s+)?`;
/** Sueltas, sin «a las». */
const BARE = [
  new RegExp(`${BARE_PRE}(${HOUR_24})\\s*hs?\\b${NOT_OF}`),
  // «Horas» también cuenta cuánto («dormir 8 horas»): solo cuando no hay duda.
  new RegExp(`${BARE_PRE}(1[3-9]|2[0-3]|0\\d)\\s*horas\\b${NOT_OF}`),
  new RegExp(
    `${START}(?:las?\\s+)?(${HOUR_24}|${HOUR_WORD})\\s+y\\s+(media|cuarto)\\b(?!\\s+(?:horas?|docenas?)\\b)${NOT_OF}`,
  ),
  new RegExp(
    `${START}(?:(?:de\\s+)?las?\\s+)?(${HOUR_24}|${HOUR_WORD})(?=\\s+(?:de\\s+la\\s+(?:${PART})|del\\s+mediodia)\\b)`,
  ),
];

const PART_OF_DAY = [
  new RegExp(`\\b(?:de|a|por|en)\\s+la\\s+(${PART})\\b`),
  /\b(?:(?:al?|el|del)\s+)?(mediodia)\b/,
  /\b(?:(?:(?:a|de)\s+)?la\s+|a\s+)?(medianoche)\b/,
  // «el viernes de mañana», «mañana de tarde».
  new RegExp(`(?<=\\b(?:${DAY}|hoy|manana)\\s+)de\\s+(${PART})\\b`),
];
const PART_TODAY = /\besta\s+(manana|tarde|noche)\b/;

const WEEKDAY = `${START}${PRE}(?:proximo\\s+)?(${DAY})`;
const WEEKDAY_NEXT_WEEK = new RegExp(
  `${WEEKDAY}\\s+de\\s+la\\s+(?:semana\\s+que\\s+viene|proxima\\s+semana)\\b`,
);
const WEEKDAY_AND_DATE = new RegExp(`${WEEKDAY}\\s+(\\d{1,2})\\b(?![/:.-]\\d|\\s*%)`);
const WEEKDAY_ALONE = new RegExp(`${WEEKDAY}(?:\\s+(?:que\\s+viene|proximo))?\\b`);
const WEEKDAY_TO = new RegExp(`^\\s+a\\s+(?:${DAY})\\b`);
const NEAR_DAYS: [RegExp, number][] = [
  [new RegExp(`${START}${PRE}pasado\\s+manana\\b`), 2],
  [new RegExp(`(?<!\\b(?:la|una|cada|otra|media)\\s+)${START}${PRE}manana\\b`), 1],
  [new RegExp(`${START}${PRE}hoy\\b`), 0],
];
/** «el 15», «el 15 del mes que viene»; no «el 15 de jamón» ni «el 15%». */
const DAY_NUMBER = new RegExp(
  `${START}(?:(?:para|desde|hasta|antes\\s+de)\\s+)?el\\s+(?:dia\\s+)?(\\d{1,2})(?:(?<=\\b1)(?:ro|[°º]))?` +
    "(?:\\s+(?:del\\s+(mes\\s+que\\s+viene|proximo\\s+mes)|de\\s+(este\\s+mes)))?" +
    "(?![\\w°º]|[/:.,-]\\d|\\s*%|\\s+del?\\s+(?!cada\\b))",
);

/** Los minutos de un `SPAN` (sus seis grupos, en orden). */
function spanMin(m: RegExpMatchArray): number {
  const [, half, hourAndHalf, hours, fraction, extra, minutes] = m;
  if (half) return 30;
  if (hourAndHalf) return 90;
  if (minutes) return toNum(minutes);
  return toNum(hours) * 60 + fractionMin(fraction) + Number(extra ?? 0);
}

function fractionMin(word: string | undefined): number {
  if (word === "media") return 30;
  if (word === "cuarto") return 15;
  return toNum(word ?? "0");
}

/** ¿Hay que suponer si es de mañana o de tarde? */
const isGuess = (hour: number, part: string | null) => !part && hour >= 1 && hour <= 7;

/** La hora y la parte del día con «am» o «pm». «Mañana 12 am» son las 00:00 de mañana. */
function halfDay(hour: number, half: string | undefined): { hour: number; part: string | null } {
  if (!half) return { hour, part: null };
  return half === "p" ? { hour, part: "tarde" } : { hour: hour % 12, part: "manana" };
}

/** Minutos desde las 00:00 del día nombrado; con 24 h o más, ya es el siguiente. */
function minuteOfDay(
  hour: number,
  min: number,
  part: string | null,
  guess: "manana" | "tarde" = "tarde",
): number {
  let h = hour;
  if (part === "noche" || part === "medianoche" || (part === "madrugada" && h === 12)) {
    // «las 12 de la noche» (o «las 2 de la noche») son del día siguiente.
    if (h === 12 || h <= 5) h = (h % 12) + 24;
    else if (h < 12) h += 12;
  } else if (part === "tarde" && h < 12) h += 12;
  else if (part === "mediodia" && h >= 1 && h <= 3) h += 12;
  // «a las 7» sin aclarar: se asume la tarde; la vista previa lo muestra en 24 h.
  else if (guess === "tarde" && isGuess(h, part)) h += 12;
  return h * 60 + min;
}

/** «07:30» con el cero adelante ya está en 24 h: es a la mañana, no se supone la tarde. */
function in24h(hour: string | undefined): "manana" | null {
  return hour?.length === 2 && hour.startsWith("0") ? "manana" : null;
}

/** Una punta de un rango: hora y minutos tal como se escribieron. */
type RangeEnd = { hour: number; min: number; part: string | null };

/** Las puntas de «de 10 a 12» en minutos del día. Lo que dice una punta aclara la otra. */
function resolveRange(
  from: RangeEnd,
  to: RangeEnd,
  part: string | null,
  guess: "manana" | "tarde",
): [number, number] {
  const literal = from.hour * 60 + from.min;
  const toPart = to.part ?? (from.part ? null : part);
  if (from.part || !toPart) {
    let start = minuteOfDay(from.hour, from.min, from.part, guess);
    let end = to.part ? minuteOfDay(to.hour, to.min, to.part) : to.hour * 60 + to.min;
    // «de 7 a 15»: con el final en 24 h, el principio también.
    if (!from.part && to.hour >= 12 && literal < end) start = literal;
    while (end <= start) end += to.part ? 24 * 60 : 12 * 60;
    return [start, end];
  }
  // «de 11 a 3 de la tarde»: el principio más cercano antes del final.
  let end = minuteOfDay(to.hour, to.min, toPart);
  // «de 10 a 1 am» termina al día siguiente; «esta mañana de 9 a 1», a las 13.
  while (end <= literal) end += to.part ? 24 * 60 : 12 * 60;
  const later = literal + 12 * 60;
  return [from.hour <= 12 && later < end ? later : literal, end];
}

/** La fecha si existe (nunca el 31/2 corrido a marzo). */
function realDate(year: number, month: number, day: number): Date | null {
  const d = new Date(year, month, day);
  return month >= 0 && day >= 1 && d.getDate() === day ? d : null;
}

/** Ese día y mes en el año dado o, sin año, la próxima vez que caiga (el 29/2, en el bisiesto). */
function dateOf(day: number, month: number, year: string | undefined, now: Date): Date | null {
  if (month > 11) return null;
  if (year) return realDate(Number(year) + (year.length === 2 ? 2000 : 0), month, day);
  for (let k = 0; k <= 8; k++) {
    const d = realDate(now.getFullYear() + k, month, day);
    if (d && d >= startOfDay(now)) return d;
  }
  return null;
}

/** El próximo día `n`: este mes o, si ya pasó o el mes no lo tiene, el primero que lo tenga. */
function nextDayNumber(n: number, now: Date): Date | null {
  for (let k = 0; k < 3; k++) {
    const d = realDate(now.getFullYear(), now.getMonth() + k, n);
    if (d && d >= startOfDay(now)) return d;
  }
  return null;
}

/**
 * `hasDay` y `hasTime` dicen qué se entendió: el día, la hora, los dos o, si `date` es
 * `null`, nada. Lo que no se entendió va supuesto en `date`: sin hora, las 9; sin día, la
 * próxima vez que llega esa hora. Quien no quiera suponer mira las dos marcas.
 */
export type ParsedWhen = {
  /** El momento entendido, o `null` si no hay ni día ni hora. */
  date: Date | null;
  /** Los tramos `[desde, hasta)` del texto que dicen cuándo (para sacarlos del título). */
  used: [number, number][];
  hasTime: boolean;
  hasDay: boolean;
  /** Cuánto dura, si lo dice («de 10 a 12», «por 2 horas»). */
  durationMin?: number;
  /** La hora es de 1 a 7 y no dijo de qué parte del día: se supuso. */
  guessedPart?: true;
};

/** Fecha y hora en rioplatense, relativas a `now`. `morning`: lo que se supone es la mañana. */
export function parseWhen(
  input: string,
  now: Date,
  { morning = false }: { morning?: boolean } = {},
): ParsedWhen {
  const guess = morning ? "manana" : "tarde";
  let guessedPart = false;
  // Lo ya leído se tapa con «|»: no se lee dos veces ni junta lo que estaba separado.
  let rest = norm(input.normalize("NFC"));
  const used: [number, number][] = [];
  const cover = (from: number, to: number) => {
    rest = rest.slice(0, from) + "|".repeat(to - from) + rest.slice(to);
  };
  const hide = (m: RegExpMatchArray) => cover(m.index ?? 0, (m.index ?? 0) + m[0].length);
  const take = (m: RegExpMatchArray | null) => {
    if (m) {
      used.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
      hide(m);
    }
    return m;
  };
  const nothing: ParsedWhen = { date: null, used: [], hasTime: false, hasDay: false };

  let durationMin: number | undefined;
  const forSpan = take(rest.match(SPAN_FOR));
  if (forSpan) durationMin = spanMin(forSpan);
  const result = (date: Date, hasDay: boolean, hasTime: boolean): ParsedWhen => ({
    date,
    used,
    hasTime,
    hasDay,
    ...(durationMin === undefined ? {} : { durationMin }),
    ...(guessedPart ? { guessedPart } : {}),
  });

  const inSpan = take(rest.match(SPAN_IN));
  if (inSpan) {
    const date = new Date(now.getTime() + spanMin(inSpan) * MIN_MS);
    date.setSeconds(0, 0);
    return result(date, true, true);
  }

  // ── El día, con número y mes ──
  let day: Date | null = null;
  // Una fecha que no existe o que son varios días: sin otro día, no se lee nada.
  let unreadable = false;
  const several = rest.match(SEVERAL_DAYS);
  if (several) {
    unreadable = true;
    hide(several);
  }

  const inDays = take(rest.match(DAYS_IN));
  if (inDays) day = addDays(now, toNum(inDays[1]) * (inDays[2]?.startsWith("s") ? 7 : 1));

  // ── Rango y hora ──
  let range: [RangeEnd, RangeEnd] | null = null;
  for (const m of [...rest.matchAll(BETWEEN), ...rest.matchAll(RANGE)]) {
    if (m[0].startsWith("entre") && !m[9] && !m[10]) continue;
    const before = rest.slice(0, m.index);
    const after = rest.slice(m.index + m[0].length);
    // «el viernes 18 a las 21»: el 18 es el día, no el principio.
    if (/\sa\s+las?\s/.test(m[0]) && !/^(?:de|desde|(?:a\s+)?las?)\s|^\d+:/.test(m[0])) continue;
    const sure = RANGE_SURE.test(m[0]);
    const dash = !/\s(?:a|hasta)\s/.test(m[0]);
    if (!sure && (dash || !/^(?:de|desde)\s/.test(m[0]))) continue;
    if (!sure && (!RANGE_FREE.test(after) || NOT_DATE_BEFORE.test(before))) continue;
    const end = (k: number): RangeEnd => {
      const said = halfDay(toNum(m[k]), m[k + 4]);
      return {
        hour: said.hour,
        min: Number(m[k + 1] ?? fractionMin(m[k + 2])),
        part: m[k + 3] ?? said.part ?? in24h(m[k]),
      };
    };
    const [from, to] = [end(1), end(6)];
    if (from.hour > 23 || to.hour > 24 || from.min > 59 || to.min > 59) continue;
    // «de 10 a 12 am»: puede ser hasta el mediodía o hasta la medianoche.
    if (!from.part && m[10] === "a" && to.hour === 0) {
      hide(m);
      continue;
    }
    range = [from, to];
    take(m);
    break;
  }

  // ── El día con mes (después del rango: «el 15/3 de 10 a 12») ──
  for (const re of [NAMED_DATE, NUMERIC_DATE]) {
    if (day) break;
    for (const m of rest.matchAll(re)) {
      const g = m.groups ?? {};
      const pre = g.pre ?? "";
      const sure = DATE_SURE.test(pre);
      const before = rest.slice(0, m.index) + pre;
      const after = rest.slice(m.index + m[0].length);
      const year = g.y ?? g.y2;
      if (NOT_DATE_BEFORE.test(before)) continue;
      const d = g.d === "primero" ? 1 : Number(g.d);
      let month = Number(g.m) - 1;
      if (g.month) month = MONTHS.indexOf(g.month.replace("set", "sep").slice(0, 3));
      else if (!sure && !year) {
        if (g.sep !== "/" && g.sep !== "-") continue;
        if (d <= month && FRACTION_AFTER.test(after)) continue;
        // «2-1», «15-20 globos», «10-12 empanadas»: un resultado o una cantidad.
        if (g.sep === "-") {
          if (/^\d-\d$/.test(m[0].slice(pre.length)) || month > 11) continue;
          if (d <= month && !RANGE_FREE.test(after)) continue;
        }
      }
      // «24/7» suelto es casi siempre «todo el tiempo»; «el 24/7» sí es la fecha.
      const always = !sure && !year && d === 24 && month === 6 && g.sep === "/";
      day = always ? null : dateOf(d, month, year, now);
      if (day) take(m);
      else {
        unreadable = true;
        hide(m);
      }
      break;
    }
  }

  // ── La hora: «19:30», «a las 7 y media», «19 hs», «7 de la tarde» ──
  let hour: number | null = null;
  let min = 0;
  let exact: string | null = null;
  // Las que tienen «am» o «pm». Una dudosa se tapa: ni se lee ni sale del título.
  const clear: RegExpExecArray[] = [];
  for (const m of range ? [] : rest.matchAll(HOUR_AM_PM)) {
    const { at: said, h = "", mm = "0", sign, extra = "" } = m.groups ?? {};
    // «17 pm» no se adivina.
    if (toNum(h) > 12 || Number(mm) > 59) continue;
    const doubt = AM_PM_DOUBT.exec(rest.slice(0, m.index + m[0].indexOf(h)));
    // «a las 7 y 10 pm» son minutos; «7 y 10 pm» y «a las 8 y 9 pm», quizás dos horas.
    const count = fractionMin(extra || undefined);
    const fraction = !extra || extra === "cuarto" || (extra === "media" && sign === "y");
    const minutes = fraction || (said && count > 0 && count < 60 && count % 5 === 0);
    // «ocho pm» sin «a las» puede ser una cantidad; «las doce menos diez pm» no cierra.
    const odd = (!said && !/\d/.test(h)) || (sign === "menos" && toNum(h) === 12);
    const counted = !said && NOT_DATE_BEFORE.test(rest.slice(0, m.index));
    if (doubt || counted || !minutes || odd) {
      cover(doubt?.index ?? m.index, m.index + m[0].length);
    } else clear.push(m);
  }
  const [amPm] = clear;
  if (amPm && clear.length > 1 && !amPm.groups?.at) clear.forEach(hide);
  else if (amPm) {
    take(amPm);
    const { h, mm, sign, extra } = amPm.groups ?? {};
    ({ hour, part: exact } = halfDay(toNum(h), amPm.at(-1)));
    min = Number(mm ?? fractionMin(extra)) * (sign === "menos" ? -1 : 1);
  }
  const digital = range || hour !== null ? null : rest.match(DIGITAL);
  if (digital) {
    const [, said, h, sep, mm] = digital;
    if (Number(h) <= 23 && Number(mm) <= 59) {
      take(digital);
      exact = in24h(h);
      hour = Number(h);
      min = Number(mm);
    } else if (said || sep === ":") return nothing;
  }
  if (!range && hour === null) {
    const spoken = take(rest.match(SPOKEN));
    if (spoken) {
      hour = toNum(spoken[1]);
      exact = in24h(spoken[1]);
      min = spoken[3] ? -15 : fractionMin(spoken[2]);
      if (hour > 23 || min > 59) return nothing;
    }
  }
  for (const re of BARE) {
    if (range || hour !== null) break;
    const m = take(rest.match(re));
    if (!m) continue;
    hour = toNum(m[1]);
    exact = in24h(m[1]);
    min = fractionMin(m[2]);
  }
  const end = used.at(-1)?.[1] ?? 0;
  const half = hour === null ? null : THEN_AM_PM.exec(rest.slice(end));
  if (half && hour !== null) {
    const from = used.pop()?.[0] ?? 0;
    cover(from, end + half[0].length);
    // «17 am», «0 pm», «las doce menos cuarto pm»: no cierra, así que no se lee.
    if (half[1] === "a" ? hour > 12 : hour === 0) hour = null;
    else if (hour === 12 && min < 0) hour = null;
    else {
      used.push([from, end + half[0].length]);
      ({ hour, part: exact } = halfDay(hour, half[1]));
    }
  }

  // La parte del día aclara la hora: «esta noche a las 9» son las 21, y es hoy.
  let part: string | null = null;
  for (const re of PART_OF_DAY) part ??= take(rest.match(re))?.[1] ?? null;
  const today = part ? null : take(rest.match(PART_TODAY));
  if (today) part = today[1] ?? null;

  let at: number | null = null;
  if (range) {
    const [start, end] = resolveRange(range[0], range[1], part, guess);
    at = start;
    // Con el final en 24 h («de 7 a 15») o aclarado, no hubo que suponer.
    const [from, to] = range;
    guessedPart = isGuess(from.hour, from.part ?? to.part ?? part) && to.hour < 12;
    durationMin = end - start;
  } else if (hour !== null) {
    at = minuteOfDay(hour, min, part ?? exact, guess);
    guessedPart = isGuess(hour, part ?? exact);
  } else if (part) at = PART_AT[part] ?? null;

  // ── El día relativo a hoy ──
  for (const [re, days] of NEAR_DAYS) {
    if (!day && take(rest.match(re))) day = addDays(now, days);
  }
  if (!day) {
    const inDow = (name: string | undefined) => (DOW.indexOf(name ?? "") - now.getDay() + 7) % 7;
    const nextWeek = take(rest.match(WEEKDAY_NEXT_WEEK));
    const dated = rest.match(WEEKDAY_AND_DATE);
    const date = dated ? nextDayNumber(Number(dated[2]), now) : null;
    const alone = rest.match(WEEKDAY_ALONE);
    if (nextWeek) {
      const monday = inDow("lunes") || 7;
      day = addDays(now, monday + ((DOW.indexOf(nextWeek[1] ?? "") + 6) % 7));
    } else if (dated && date && DOW[date.getDay()] === dated[1]) {
      // «el viernes 18»: el número acompaña al día solo si coinciden.
      take(dated);
      day = date;
    } else if (alone) {
      day = addDays(now, inDow(alone[1]) || 7);
      // «todos los lunes», «de lunes a viernes»: se propone el próximo, pero el título lo conserva.
      const before = rest.slice(0, alone.index);
      const after = rest.slice((alone.index ?? 0) + alone[0].length);
      if (!/\b(?:los|cada)\s+$/.test(before) && !WEEKDAY_TO.test(after)) take(alone);
    }
  }
  const numbered = day ? null : take(rest.match(DAY_NUMBER));
  if (numbered) {
    const n = Number(numbered[1]);
    if (numbered[2]) day = realDate(now.getFullYear(), now.getMonth() + 1, n);
    else if (numbered[3]) day = realDate(now.getFullYear(), now.getMonth(), n);
    else day = nextDayNumber(n, now);
    unreadable ||= !day;
  }

  if (!day && unreadable) return nothing;
  if (!day && today) day = startOfDay(now);
  if (!day && at === null) return nothing;

  const on = (days: number, minutes: number) => {
    const d = day ?? now;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 0, minutes);
  };
  // Con día, las 24 h son el comienzo del siguiente; sin día, la próxima vez que llega esa hora.
  if (day) return result(on(0, at ?? 9 * 60), true, at !== null);
  const next = on(0, (at ?? 0) % (24 * 60));
  return result(next > now ? next : on(1, (at ?? 0) % (24 * 60)), false, true);
}

/** El título: el texto sin los tramos que dicen cuándo, sin conectores ni comas sueltas. */
export function titleFrom(input: string, used: readonly [number, number][]): string {
  const text = input.normalize("NFC");
  if (!used.length) return capitalize(text.replace(/\s+/g, " ").trim());
  const chars = text.split("");
  for (const [a, b] of used) for (let i = a; i < b; i++) chars[i] = " ";
  const clean = chars
    .join("")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s*([,;])(?:\s*[,;])*/g, "$1")
    .replace(/^[\s,;:]+|[\s,;:-]+$/g, "")
    .replace(/\s+(a|el|para|en|de)$/i, "");
  return capitalize(clean);
}
