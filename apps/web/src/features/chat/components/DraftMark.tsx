/**
 * «Borrador»: la fila de una conversación con algo escrito y sin mandar. Es
 * un dato de la fila, como cuándo: en tinta suave y en el tamaño chico. Para
 * un lector, el nombre de la fila termina en «, con un borrador».
 */
export function DraftMark() {
  return (
    <>
      <span aria-hidden className="shrink-0 text-body-sm text-[var(--color-ink-soft)]">
        Borrador
      </span>
      <span className="sr-only">, con un borrador</span>
    </>
  );
}
