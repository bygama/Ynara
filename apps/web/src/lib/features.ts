import { env, shouldEnableMocks } from "./env";

/**
 * Funciones del front que todavía no tienen backend (PENDIENTES-2026-11 §2.3).
 * Apagadas no se muestran: la app no ofrece lo que no puede cumplir. Cuando una
 * tenga su endpoint, se prende acá.
 */
export const FEATURES: Record<"avisos" | "checkin" | "paidPlan" | "newDesign", boolean> = {
  /** Avisos / anticipaciones (CON-08): no hay endpoint. Existen solo como demo,
   *  con los mocks prendidos, igual que el resto de los datos de ejemplo. */
  avisos: shouldEnableMocks,
  /** Check-in matinal (CON-09): hoy no guarda nada. */
  checkin: false,
  /** Plan pago (ADR-043): solo lo que ofrece pagar, o sea el botón de Premium,
   *  el paywall, `/tu?plan=` y el enlace del tope. El plan, el uso de hoy y la baja se
   *  ven siempre en Vos. Apagado en producción hasta prender el cobro; para probarlo,
   *  con los mocks y `NEXT_PUBLIC_PAID_PLAN=true`. */
  paidPlan: shouldEnableMocks && env.NEXT_PUBLIC_PAID_PLAN,
  /** Diseño nuevo (la demo en la app, plan del 12/12): el marco con riel, muesca,
   *  rincón y columna derecha, la paleta ⌘K en lugar de `/buscar` y Marfil por
   *  defecto. Apagado, la app es la de siempre. Sale de `NEXT_PUBLIC_NEW_DESIGN`. */
  newDesign: env.NEXT_PUBLIC_NEW_DESIGN,
};
