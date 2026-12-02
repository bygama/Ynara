import { shouldEnableMocks } from "./env";

/**
 * Funciones del front que todavía no tienen backend (PENDIENTES-2026-11 §2.3).
 * Apagadas no se muestran: la app no ofrece lo que no puede cumplir. Cuando una
 * tenga su endpoint, se prende acá.
 */
export const FEATURES: Record<"avisos" | "checkin" | "paidPlan", boolean> = {
  /** Avisos / anticipaciones (CON-08): no hay endpoint. Existen solo como demo,
   *  con los mocks prendidos, igual que el resto de los datos de ejemplo. */
  avisos: shouldEnableMocks,
  /** Check-in matinal (CON-09): hoy no guarda nada. */
  checkin: false,
  /** Plan pago (CON-10): no hay cobro ni plan real. */
  paidPlan: false,
};
