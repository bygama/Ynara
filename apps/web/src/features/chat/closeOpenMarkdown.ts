/**
 * Markdown que todavía está llegando, nunca dibujado a medias.
 *
 * Port del `rematar` de Orbe, que a su vez porta `remend` de Streamdown
 * (Apache-2.0 © Vercel, https://github.com/vercel/streamdown, `packages/remend`):
 * mientras la respuesta se revela, el corte puede caer en una construcción que
 * abrió y no cerró —`**negrita`, `*suave`, `` `código ``, un bloque de código,
 * `[un enlace`, `[un enlace](https://ejem`— o en una línea que es solo la marca
 * de un bloque —`-`, `2.`, un subrayado, un `#` suelto—, que el parser dibuja
 * como caracteres crudos, una viñeta vacía o un título de un solo signo. Esto
 * cierra lo que abrió y retiene lo que todavía no abrió nada.
 *
 * Solo cambia el pedazo que se muestra mientras se revela: el texto del modelo
 * no se toca. Sin GFM (el chat no lo usa), sin citas ni marcadores de entidad.
 */

/** La línea que abre o cierra un bloque de código: tres o más backticks o virgulillas. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** El bloque de código que quedó abierto al final de `text`, si hay: su marca. */
function openFence(text: string): string | null {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (mark === undefined) continue;
    if (open === null) open = mark;
    else if (mark.startsWith(open.charAt(0)) && mark.length >= open.length) open = null;
  }
  return open;
}

/** Una última línea que es solo la marca de un bloque: viñeta, número, subrayado o numerales. */
const LONE_MARKER = /(^|\n)[ \t]*([-*+]|\d{1,9}[.)]|=+|-{2,}|#{1,6})[ \t]*$/;

/** La primera línea de un ítem de lista: lo que una línea sangrada después continúa. */
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])[ \t]/;

/**
 * El texto sin sus bloques de código —las líneas de un bloque cerrado y las de
 * uno sangrado (cuatro espacios o tab tras una línea en blanco, fuera de una
 * lista)—, cuyos backticks y asteriscos son texto, no marcas.
 */
function withoutCodeBlocks(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  let previous = "";
  let inList = false;
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence.charAt(0)) === true && mark.length >= fence.length) fence = null;
    } else if (mark !== undefined) {
      fence = mark;
    } else if (
      /^( {4}|\t)/.test(line) &&
      (previous.trim() === "" || /^( {4}|\t)/.test(previous)) &&
      !inList
    ) {
      // Línea de un bloque sangrado.
    } else {
      if (line.trim() !== "" && !/^\s/.test(line)) inList = LIST_ITEM.test(line);
      kept.push(line);
    }
    previous = line;
  }
  return kept.join("\n");
}

/** El texto sin sus `código` cerrados y sin lo que sigue a uno abierto: donde el énfasis significa algo. */
function proseOf(text: string): string {
  const withoutClosed = withoutCodeBlocks(text).replace(/`[^`\n]*`/g, "");
  const open = withoutClosed.indexOf("`");
  return open === -1 ? withoutClosed : withoutClosed.slice(0, open);
}

/**
 * Cuántas veces `mark` puede abrir o cerrar un énfasis en `text`: un `**` en
 * cualquier lado; un `*` con palabra al menos de un lado (una viñeta y `2 * 3`
 * tienen espacio de los dos) y no adentro de una (`2*3`); un `_` en el borde de
 * una palabra (nunca el de `snake_case`).
 */
function count(text: string, mark: "**" | "*" | "_"): number {
  if (mark === "**") return text.split("**").length - 1;
  const withoutDoubles = text.replaceAll("**", "");
  // Un `*` entre dos letras o cifras —`2*3`— se lee tal cual: cerrarlo
  // pondría en cursiva toda la cola por un instante.
  const pattern =
    mark === "*"
      ? /(?<![\p{L}\p{N}])\*(?=\S)|(?<=\S)\*(?![\p{L}\p{N}])/gu
      : /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;
  return (withoutDoubles.match(pattern) ?? []).length;
}

/**
 * El texto como se puede dibujar ahora: un bloque de código abierto se cierra
 * (una línea de cierre a medio escribir se retiene), una última línea que es
 * solo una marca se retiene, una marca final que no abrió nada se saca, un
 * enlace abierto se dibuja como sus palabras, un `código` abierto se cierra y un
 * `**`, `*` o `_` abierto se cierra al final.
 */
export function closeOpenMarkdown(text: string): string {
  const fence = openFence(text);
  if (fence !== null) {
    // La línea de cierre que se está escribiendo se retiene; el bloque cierra en su propia línea.
    const withoutHalf = text.replace(/\n {0,3}(`{1,2}|~{1,2})$/, "");
    return `${withoutHalf}${withoutHalf.endsWith("\n") ? "" : "\n"}${fence}`;
  }
  // Una marca al final que todavía no abrió nada y una última línea que es solo
  // la marca de un bloque se retienen, hasta que no quede ninguna: retener una
  // puede dejar otra al descubierto («- **» → «- »).
  let out = text;
  for (let before = ""; before !== out; ) {
    before = out;
    out = out.replace(/(\*\*|\*|_|`)+$/, "").replace(LONE_MARKER, "");
  }
  // Un enlace abierto —`[palabras` o `[palabras](https://ejem`— se dibuja como
  // sus palabras hasta que cierre: un enlace a medias no lleva a ningún lado.
  out = out.replace(/\[([^\]\n]*)\]\(([^)\s]*)$/, "$1").replace(/\[([^\]\n]*)$/, "$1");

  const prose = proseOf(out);
  const closers: string[] = [];
  if (count(prose, "_") % 2 === 1) closers.push("_");
  if (count(prose, "*") % 2 === 1) closers.push("*");
  if (count(prose, "**") % 2 === 1) closers.push("**");
  // Un `código` abierto cierra primero, adentro del énfasis que abrió antes.
  const code =
    (
      withoutCodeBlocks(out)
        .replace(/`[^`\n]*`/g, "")
        .match(/`/g) ?? []
    ).length %
      2 ===
    1
      ? "`"
      : "";
  // El cierre tiene que tocar su palabra: «**7 **» dibuja sus asteriscos.
  if (code === "" && closers.length > 0) out = out.trimEnd();
  return `${out}${code}${closers.join("")}`;
}
