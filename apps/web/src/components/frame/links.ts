import type { MemoryLayer } from "@ynara/shared-schemas";

/**
 * Los enlaces que abren un ítem en su pantalla (la paleta, los rincones, las
 * pilas). Cada pantalla lee su parámetro y abre la hoja del ítem; sin la hoja, el
 * parámetro no hace nada y se ve la pantalla. Se arman acá para que la paleta y
 * las pantallas (PRs 4–6) usen los mismos nombres.
 *
 *  - Agenda: `/agenda?evento=<id>` (PR 4).
 *  - Hoy: `/hoy?pendiente=<id>` (PR 4).
 *  - Memoria: `/memoria?recuerdo=<ref>&capa=<layer>` (PR 6: la hoja del recuerdo
 *    reemplaza a `/memoria/[id]`).
 */
export const ITEM_PARAMS = {
  event: "evento",
  task: "pendiente",
  memory: "recuerdo",
  layer: "capa",
} as const;

function withParams(path: string, params: Record<string, string>): string {
  return `${path}?${new URLSearchParams(params).toString()}`;
}

export function eventHref(id: string): string {
  return withParams("/agenda", { [ITEM_PARAMS.event]: id });
}

export function taskHref(id: string): string {
  return withParams("/hoy", { [ITEM_PARAMS.task]: id });
}

export function memoryHref(ref: string, layer: MemoryLayer): string {
  return withParams("/memoria", { [ITEM_PARAMS.memory]: ref, [ITEM_PARAMS.layer]: layer });
}
