/** Un bloque de código entre cercas, para dejarlo como está. */
const FENCE = /^[ \t]*(```|~~~)[^\n]*\n([\s\S]*?)(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm;

/** La fila que separa el encabezado de una tabla (`|---|:-:|`). */
const TABLE_RULE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?)?\s*$/;

function plainLine(line: string): string {
  const row = /^\s*\|(.+)\|\s*$/.exec(line);
  // Una tabla queda separada por tabulaciones: pegada en una planilla sigue siendo tabla.
  if (row?.[1] !== undefined) {
    return row[1]
      .split("|")
      .map((cell) => cell.trim())
      .join("\t");
  }
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s{0,3}(?:>\s?)+/, "")
    .replace(/^(\s*)[*+-]\s+(?:\[[ xX]\]\s+)?/, "$1- ");
}

function plainProse(markdown: string): string {
  return (
    markdown
      .split("\n")
      .filter((line) => !TABLE_RULE.test(line) && !/^\s*(?:[-*_]\s*){3,}$/.test(line))
      .map(plainLine)
      .join("\n")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Un enlace conserva su dirección, salvo que el texto ya sea la dirección.
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, text: string, href: string) =>
        text === href ? text : `${text} (${href})`,
      )
      .replace(/(\*\*\*|\*\*|\*|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
      // `_` solo alrededor de una palabra: adentro (`snake_case`) es del texto.
      .replace(/(?<![\p{L}\p{N}_])(__|_)(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}_])/gu, "$2")
      .replace(/`([^`\n]+)`/g, "$1")
      .replace(/\\([\\`*_{}[\]()#+.!|>~-])/g, "$1")
  );
}

/**
 * Una respuesta en markdown como texto para pegar en otro lado: sin asteriscos ni
 * numerales, con sus renglones, sus listas y su código tal cual.
 */
export function plainText(markdown: string): string {
  let out = "";
  let from = 0;
  for (const block of markdown.matchAll(FENCE)) {
    out += plainProse(markdown.slice(from, block.index)) + (block[2] ?? "");
    from = block.index + block[0].length;
  }
  return (out + plainProse(markdown.slice(from))).replace(/\n{3,}/g, "\n\n").trim();
}
