import { capitalize, dayDiff, startOfDay } from "./time";

/**
 * Alta de eventos en lenguaje natural, en el cliente (plan del 12/12, «Se queda en
 * el cliente»; demo `brain.js → parseWhen`). Entiende «dentista mañana 19 hs»,
 * «reunión el viernes a las 10 y media», «cena hoy a la noche». No crea nada: la
 * Agenda muestra la vista previa y la persona confirma.
 */

/** Minúsculas y sin tildes, con el mismo largo que el texto en NFC (los índices coinciden). */
function norm(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const NUM: Record<string, number> = {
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
};
const DOW = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const PART_HOUR: Record<string, number> = {
  manana: 9,
  tarde: 16,
  noche: 21,
  "al mediodia": 12,
  "a la madrugada": 6,
};

export type ParsedWhen = {
  /** El momento entendido, o `null` si no hay ni día ni hora. */
  date: Date | null;
  /** Los tramos `[desde, hasta)` del texto que dicen cuándo (para sacarlos del título). */
  used: [number, number][];
  hasTime: boolean;
  hasDay: boolean;
};

/** Fecha y hora en rioplatense, relativas a `now`. Sin hora, las 9; sin día, la próxima vez que llega esa hora. */
export function parseWhen(input: string, now: Date): ParsedWhen {
  const n = norm(input.normalize("NFC"));
  const used: [number, number][] = [];
  const take = (m: RegExpMatchArray | null) => {
    if (m && m.index !== undefined) used.push([m.index, m.index + m[0].length]);
    return m;
  };
  let hour: number | null = null;
  let min = 0;
  let part: string | null = null;

  // La parte del día va antes que la hora: «esta noche a las 9» son las 21, no las 9.
  // «esta tarde/noche» además dice que es hoy.
  let partToday = false;
  const partM =
    take(n.match(/\b(?:de|a|por) la (manana|tarde|noche)\b/)) ||
    take(n.match(/\b(al mediodia|a la madrugada)\b/));
  if (partM) part = partM[1] ?? null;
  else {
    const todayPart = take(n.match(/\besta (manana|tarde|noche)\b/));
    if (todayPart) {
      part = todayPart[1] ?? null;
      partToday = true;
    }
  }

  let m = take(n.match(/\b(?:a las?|tipo|para las?)?\s*(\d{1,2})[:.](\d{2})\s*(?:hs|h|horas)?\b/));
  if (m) {
    hour = Number(m[1]);
    min = Number(m[2]);
  }
  if (hour === null) {
    m = take(
      n.match(
        /\b(?:a las?|tipo|para las?)\s+(\d{1,2}|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)(\s+y\s+(media|cuarto))?\s*(?:hs|h|horas)?\b/,
      ),
    );
    if (m) {
      const word = m[1] ?? "";
      hour = NUM[word] ?? Number(word);
      if (m[3] === "media") min = 30;
      if (m[3] === "cuarto") min = 15;
    }
  }
  if (hour === null) {
    m = take(n.match(/\b(\d{1,2})\s*(?:hs|horas|h)\b/));
    if (m) hour = Number(m[1]);
  }
  // «a las 12 de la noche» (o «a las 2 de la noche»): la madrugada del día siguiente.
  let nextDay = false;
  if (hour === null && part) hour = PART_HOUR[part] ?? null;
  else if (hour !== null && part === "noche" && (hour === 12 || hour <= 5)) {
    hour %= 12;
    nextDay = true;
  } else if (hour !== null && hour < 12) {
    if (part === "tarde" || part === "noche") hour += 12;
    // «a las 7» sin aclarar: se asume la tarde; la vista previa lo muestra en 24 h.
    else if (!part && hour >= 1 && hour <= 7) hour += 12;
  }
  if (hour !== null && (hour > 23 || min > 59))
    return { date: null, used, hasTime: false, hasDay: false };

  // El día: primero se tapan los «de la mañana» para no leerlos como «mañana».
  const blanked = n.split("");
  for (const [a, b] of used) for (let i = a; i < b; i++) blanked[i] = " ";
  const rest = blanked.join("");
  // El primer patrón que aparece decide el día (en este orden).
  const DAY_RULES: [RegExp, (match: RegExpMatchArray) => number][] = [
    [/\bpasado manana\b/, () => 2],
    [/\bmanana\b/, () => 1],
    [/\bhoy\b/, () => 0],
    [
      /\b(?:el |este |proximo )?(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/,
      (match) => (DOW.indexOf(match[1] ?? "") - now.getDay() + 7) % 7 || 7,
    ],
    [
      /\bel (?:dia )?(\d{1,2})\b/,
      (match) => {
        // Este mes o, si ya pasó, el que viene; un día que el mes no tiene («el 31»
        // en noviembre) no salta al 1: se busca el próximo mes que lo tenga.
        const n = Number(match[1]);
        for (let k = 0; k < 3; k++) {
          const d = new Date(now.getFullYear(), now.getMonth() + k, n);
          if (d.getDate() === n && d >= startOfDay(now)) return dayDiff(d, now);
        }
        return Number.NaN;
      },
    ],
  ];
  let day: number | null = null;
  for (const [re, toDay] of DAY_RULES) {
    const match = take(rest.match(re));
    if (match) {
      day = toDay(match);
      break;
    }
  }
  if (day === null && partToday) day = 0;
  if (day !== null && Number.isNaN(day)) return { date: null, used, hasTime: false, hasDay: false };
  // Las 12 de la noche de un día dado son el comienzo del siguiente.
  if (day !== null && nextDay) day += 1;

  if (day === null && hour === null) return { date: null, used, hasTime: false, hasDay: false };
  const date = new Date(now);
  date.setHours(hour ?? 9, min, 0, 0);
  if (day !== null) date.setDate(now.getDate() + day);
  else if (date <= now) date.setDate(date.getDate() + 1);
  return { date, used, hasTime: hour !== null, hasDay: day !== null };
}

/** El título: el texto sin los tramos que dicen cuándo, sin conectores sueltos al final. */
export function titleFrom(input: string, used: readonly [number, number][]): string {
  const chars = input.normalize("NFC").split("");
  for (const [a, b] of used) for (let i = a; i < b; i++) chars[i] = " ";
  const clean = chars
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .replace(
      /\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)$/i,
      "",
    )
    .replace(/\s+(a|el|para|en|de)$/i, "")
    .trim();
  return capitalize(clean);
}
