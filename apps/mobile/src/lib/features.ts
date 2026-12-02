/**
 * Funciones de la app que todavía no tienen un flujo real en mobile
 * (PENDIENTES-2026-11 §2.3). Apagadas no se muestran: la app no ofrece lo que no
 * puede cumplir. Cuando una tenga su flujo, se prende acá.
 */
export const FEATURES: Record<"oauth" | "passwordRecovery", boolean> = {
  /** Ingreso con Google o Apple (CON-12): no hay SDK nativo ni endpoint para
   *  mobile. ADR-032 define el ingreso con Google solo para la web. */
  oauth: false,
  /** Recuperar la contraseña (CON-11): la pantalla es una maqueta que dice mandar
   *  un enlace por mail. El flujo real va con un código (ADR-032 D4), sin mail. */
  passwordRecovery: false,
};
