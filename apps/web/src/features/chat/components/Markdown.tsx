"use client";

import { useMemo } from "react";
import ReactMarkdown, { type ExtraProps } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { closeOpenMarkdown } from "../closeOpenMarkdown";
import { COPY_LABEL, useCopy } from "../useCopy";
import { TEXT_ACTION } from "./textAction";

/** La clase de una palabra que está entrando (`motion.css`). */
const WORD_CLASS = "ynara-word";

const ALLOWED_TAGS = [
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
  "input",
  "li",
  "ol",
  "p",
  "pre",
  "span",
  "strong",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
];

/**
 * Schema acotado para `rehype-sanitize`: permite únicamente el subset de texto
 * enriquecido y enlaces HTTP(S)/mailto que emite el asistente, excluyendo
 * elementos embebidos o multimedia (`img`, `iframe`, `svg`, etc.). El `span`
 * solo pasa con la clase de la palabra que entra (`ynara-word`), la única que
 * agrega el revelado. De GFM pasan las tablas (con su alineación), el tachado y
 * las casillas de las listas de tareas, siempre deshabilitadas.
 */
export const CHAT_MARKDOWN_SCHEMA = {
  ...defaultSchema,
  tagNames: ALLOWED_TAGS,
  attributes: {
    a: ["href"],
    code: ["className"],
    span: [["className", WORD_CLASS]],
    th: ["align"],
    td: ["align"],
    input: [["type", "checkbox"], ["disabled", true], "checked"],
  },
  protocols: {
    href: ["http", "https", "mailto"],
  },
};

const DISALLOWED_ELEMENTS = ["img", "picture", "source", "iframe", "video", "audio", "svg"];

/** Lo mínimo de un nodo de mdast que lee el plugin de las palabras. */
type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  position?: { start: { offset?: number } };
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};

/** Nodos cuyas palabras nunca se separan: el código se dibuja como se escribió y un enlace entra entero. */
const WHOLE = new Set(["link", "inlineCode", "code"]);

/**
 * Cada palabra del texto que se está revelando en su propio span (el plugin
 * `animate` de Streamdown, Apache-2.0 © Vercel, vía el `conPalabras` de Orbe).
 * Cada palabra es un span desde que se muestra hasta que el texto se asienta,
 * así las keys de react-markdown —por etiqueta y posición entre hermanos— no se
 * corren a medida que las palabras se asientan y nada se vuelve a montar; solo
 * la palabra que EMPIEZA en `from` o después —lo que se mostraba hace 250 ms—
 * lleva `ynara-word` y entra con su fundido. La puntuación después de un
 * espacio va con la palabra de antes.
 */
function withWords(from: number) {
  const walk = (node: MdNode): void => {
    if (node.children === undefined || WHOLE.has(node.type)) return;
    node.children = node.children.flatMap((child): MdNode[] => {
      const start = child.position?.start.offset;
      if (child.type !== "text" || child.value === undefined || start === undefined) {
        walk(child);
        return [child];
      }
      let cursor = start;
      return child.value
        .split(/(\s+(?![.,;:!?)»”]))/)
        .filter((piece) => piece !== "")
        .map((piece): MdNode => {
          const at = cursor;
          cursor += piece.length;
          if (/^\s+$/.test(piece)) return { type: "text", value: piece };
          return {
            type: "word",
            data: { hName: "span", hProperties: at >= from ? { className: [WORD_CLASS] } : {} },
            children: [{ type: "text", value: piece }],
          };
        });
    });
  };
  return () => walk;
}

/** Un bloque de código con su «Copiar» (diseño nuevo): lo que se copia es el código y nada más. */
function CodeBlock({ node }: ExtraProps) {
  const inner = node?.children[0];
  const text = inner?.type === "element" ? inner.children[0] : undefined;
  const code = text?.type === "text" ? text.value.replace(/\n$/, "") : "";
  const { copy, onCopy } = useCopy(code);
  return (
    <div className="y-chat-code">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: una región que scrollea tiene que poder recibir foco (WCAG 2.1.1). */}
      <pre tabIndex={0} className="text-body-sm">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        onClick={onCopy}
        aria-label={copy === "idle" ? "Copiar el código" : COPY_LABEL[copy]}
        className={cn(TEXT_ACTION, copy === "failed" && "text-[var(--color-error)]")}
      >
        {COPY_LABEL[copy]}
      </button>
      <span aria-live="polite" className="sr-only">
        {copy === "idle" ? "" : COPY_LABEL[copy]}
      </span>
    </div>
  );
}

type Props = {
  children: string;
  /** Hasta dónde se muestra el texto mientras se revela; todo si no viene. */
  shown?: number;
  /** Lo que se mostraba hace 250 ms: las palabras de ahí en adelante entran. */
  settled?: number;
};

/**
 * El texto de una respuesta. Mientras se revela (`shown` y `settled` del
 * ritmo del turno), el pedazo visible se dibuja con lo abierto cerrado
 * (`closeOpenMarkdown`) y entero —una respuesta asentada se ve igual que una
 * terminada—, sus palabras en spans estables y las posteriores a `settled`
 * entrando. Sin ninguno de los dos —terminado o redibujado—, entero y plano.
 */
export function Markdown({ children, shown, settled }: Props) {
  const visible =
    shown === undefined || shown >= children.length
      ? children
      : closeOpenMarkdown(children.slice(0, shown));
  const from = settled ?? visible.length;
  // Las palabras guardan sus spans mientras el texto sigue llegando, así una
  // pausa no las vuelve a envolver; se desenvuelven una vez, al estar entero.
  const words = from < visible.length || (shown !== undefined && shown < children.length);
  const remarkPlugins = useMemo(
    () => (words ? [remarkGfm, withWords(from)] : [remarkGfm]),
    [words, from],
  );
  return (
    // La columna del chat llega a 768 px (tablas y código la usan entera); la
    // prosa se corta en la medida de lectura, 45–70 caracteres por línea.
    <div className="chat-markdown flex flex-col gap-2 [&>:is(p,ul,ol,blockquote,h1,h2,h3,h4)]:max-w-[var(--measure-prose)]">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={[[rehypeSanitize, CHAT_MARKDOWN_SCHEMA]]}
        disallowedElements={DISALLOWED_ELEMENTS}
        components={{
          a: ({ children: linkChildren, href }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--color-accent-text)] underline underline-offset-2"
            >
              {linkChildren}
            </a>
          ),
          // El reset de Tailwind les saca la viñeta y el número a las listas: se
          // devuelven acá, con la marca en tinta suave.
          ul: ({ children: items }) => (
            <ul className="flex list-disc flex-col gap-1 pl-5 marker:text-[var(--color-ink-soft)]">
              {items}
            </ul>
          ),
          ol: ({ children: items, start }) => (
            <ol
              start={start}
              className="flex list-decimal flex-col gap-1 pl-5 marker:text-[var(--color-ink-soft)]"
            >
              {items}
            </ol>
          ),
          // Un ítem de una lista de tareas lleva su casilla en lugar de la viñeta.
          li: ({ children: content }) => (
            <li className="pl-1 [&:has(>input)]:-ml-5 [&:has(>input)]:list-none [&>input]:mr-2 [&>input]:accent-[var(--color-accent)]">
              {content}
            </li>
          ),
          // Una tabla ancha scrollea sola, sin ensanchar la respuesta.
          table: ({ children: rows }) => (
            <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--color-border)]">
              <table className="w-full border-collapse text-left text-body-sm tabular-nums">
                {rows}
              </table>
            </div>
          ),
          th: ({ children: cell, style }) => (
            <th
              style={style}
              className="border-b border-[var(--color-border)] bg-[var(--color-bg-soft)] px-3 py-2 font-semibold text-[var(--color-ink)]"
            >
              {cell}
            </th>
          ),
          td: ({ children: cell, style }) => (
            <td
              style={style}
              className="border-b border-[var(--color-border)] px-3 py-2 align-top [tr:last-child>&]:border-b-0"
            >
              {cell}
            </td>
          ),
          ...(FEATURES.newDesign ? { pre: CodeBlock } : {}),
          code: ({ children: codeChildren, className }) => (
            <code
              className={
                className
                  ? "block overflow-x-auto rounded-[var(--radius-sm)] bg-[var(--color-bg-soft)] p-3 text-body-sm"
                  : "rounded-[var(--radius-sm)] bg-[var(--color-bg-soft)] px-1.5 py-0.5 text-body-sm"
              }
            >
              {codeChildren}
            </code>
          ),
        }}
      >
        {visible}
      </ReactMarkdown>
    </div>
  );
}
