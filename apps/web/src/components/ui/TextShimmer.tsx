/**
 * Palabras a las que les pasa la luz mientras son ciertas: el verbo de la
 * cabecera del turno («Pensando», «Escribiendo»).
 *
 * Port del `TextShimmer` de Orbe, que reconstruye el de prompt-kit (MIT ©
 * ibelick) con dos capas del compositor en vez de un degradado pintado en cada
 * cuadro: una ventana del ancho de las palabras, enmascarada a una banda suave,
 * cruza hacia la derecha, y adentro una copia en tinta plena cruza hacia la
 * izquierda, así la copia queda quieta y solo se mueve la banda. Solo
 * `transform` (`.ynara-glow`, `--motion-shimmer`, 1,8 s).
 *
 * La copia es decorativa: sus palabras salen de la hoja (`content:
 * attr(data-text)`), nunca de un segundo nodo de texto, así existen una sola
 * vez para un lector, una búsqueda o un test. Con movimiento reducido la banda
 * no se dibuja.
 */
export function TextShimmer({ children }: { children: string }) {
  return (
    <span className="relative inline-block max-w-full overflow-hidden align-bottom">
      <span className="block truncate">{children}</span>
      <span aria-hidden className="ynara-glow">
        <span
          className="ynara-glow-copy block truncate text-[var(--color-ink-deep)]"
          data-text={children}
        />
      </span>
    </span>
  );
}
