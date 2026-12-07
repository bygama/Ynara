/**
 * Clases compartidas de las filas de la barra lateral. Una fila mide 32 px con
 * puntero fino y 44 px con dedo. El nav tiene 8 px de margen y la fila otros 8:
 * la ranura del ícono (24 px) queda centrada a 28 px del borde, que es el centro
 * del riel de 56 px, así al colapsar los íconos no se mueven.
 */
export const SIDEBAR_ROW =
  "flex h-8 min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap rounded-[var(--radius-sm)] px-2 text-left text-body-sm transition-[color,background-color,transform] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:bg-[var(--color-fill-hover)] hover:text-[var(--color-ink)] active:scale-[0.97] pointer-coarse:h-11";

/** Ranura del ícono (o del diamante, o de la inicial): 24 px, centrada en el riel. */
export const SIDEBAR_SLOT = "flex size-6 shrink-0 items-center justify-center";

/** Fila seleccionada: fondo suave y tinta plena, sin color de modo. */
export const SIDEBAR_ROW_ACTIVE =
  "bg-[var(--color-fill-selected)] text-[var(--color-ink)] hover:bg-[var(--color-fill-selected)]";

/**
 * Lo que se apaga en el riel (texto, atajos): sigue en el árbol accesible. Sin
 * transición: colapsar con el botón o el atajo es instantáneo; lo único que se
 * mueve es la superficie del peek.
 */
export const sidebarLabel = "min-w-0 group-data-[rail]/sb:opacity-0";

/** Lo que en el riel no tiene sentido (Recientes): sale también del foco. */
export const sidebarRailHidden = "group-data-[rail]/sb:invisible";

/** Trazo de 1.5 px a 18 px en la grilla de 44 del set (DESIGN.md §10). */
export const SIDEBAR_ICON_STROKE = 3.6;

/** La sección activa se marca con un trazo más firme (~1.9 px), no con color. */
export const SIDEBAR_ICON_STROKE_ACTIVE = 4.6;
