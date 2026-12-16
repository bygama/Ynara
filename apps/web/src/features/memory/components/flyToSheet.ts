import { startViewTransition } from "@/lib/viewTransition";

/** De dónde sale el punto que viaja a la hoja: su caja en pantalla, su color y si es hueco. */
export type Flight = {
  x: number;
  y: number;
  size: number;
  color: string;
  hollow: boolean;
};

/** Cuánto espera, como mucho, a que la hoja esté abierta para tomar la foto de llegada. */
const OPEN_WAIT_MS = 400;

/** La caja y el color del punto de la red (`.y-mem-dot`), para la copia que viaja. */
export function flightFrom(dot: Element): Flight {
  const r = dot.getBoundingClientRect();
  const style = getComputedStyle(dot);
  const fill = style.fill;
  const hollow = fill === "transparent" || fill === "none" || fill.endsWith(", 0)");
  return {
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    // Un diamante (rotado) mide en pantalla su diagonal: el lado es ~ .7 de la caja.
    size: Math.max(8, Math.round(Math.min(r.width, r.height) * 0.75)),
    color: hollow ? style.stroke : fill,
    hollow,
  };
}

/** ¿Se puede animar el viaje? Sin la API, con menos movimiento o con la pestaña oculta, no. */
export function canFly(reduced: boolean): boolean {
  return (
    !reduced &&
    typeof document !== "undefined" &&
    "startViewTransition" in document &&
    !document.hidden
  );
}

/** Resuelve cuando la hoja abierta desde la red ya está en el DOM (o al rato, por las dudas). */
function sheetOpen(): Promise<void> {
  const ready = () => document.querySelector("dialog[open] .y-mem-via-node .y-mem-mark") !== null;
  return new Promise((resolve) => {
    if (ready()) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      done();
    });
    const timer = window.setTimeout(() => done(), OPEN_WAIT_MS);
    function done() {
      observer.disconnect();
      window.clearTimeout(timer);
      resolve();
    }
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open", "class"],
    });
  });
}

/**
 * Continuidad del punto a su hoja (demo `views.js → memorySheet`): una copia del
 * punto, ya hecha diamante, se pone sobre la red con el nombre `y-mem-node`; en
 * la hoja lo lleva su marca. La transición de vista los une: el diamante viaja
 * mientras la hoja entra (`memory.css`). `open` hace el cambio (elegir el punto
 * y pasar la URL); como la hoja se abre en un efecto, la foto de llegada espera
 * a que esté. Quien llama ya comprobó `canFly`.
 */
export function flyToSheet(from: Flight, open: () => void): void {
  const fly = document.createElement("i");
  fly.className = from.hollow ? "y-mem-fly is-hollow" : "y-mem-fly";
  fly.setAttribute("aria-hidden", "true");
  fly.style.left = `${from.x}px`;
  fly.style.top = `${from.y}px`;
  fly.style.width = `${from.size}px`;
  fly.style.height = `${from.size}px`;
  fly.style.setProperty("--c", from.color);
  document.body.append(fly);
  // La API acepta que el cambio devuelva una promesa: la foto nueva se toma al
  // cumplirse. El helper de la casa la pasa tal cual.
  startViewTransition(() => {
    fly.remove();
    open();
    return sheetOpen();
  });
  // Si la transición no llegó a correr el cambio (se salteó), la copia no queda.
  window.setTimeout(() => fly.remove(), OPEN_WAIT_MS * 3);
}
