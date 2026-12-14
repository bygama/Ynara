/**
 * Marca de «en este navegador ya se usó una cuenta». Con ella, quien vuelve cae
 * directo en «Iniciar sesión» en lugar de en «Crear cuenta».
 *
 * Es un dato del navegador, no de la persona: guarda un "1", sin mail ni id. No
 * mantiene la sesión abierta (la sesión sigue en `sessionStorage` y se va al
 * cerrar la pestaña). Si el navegador bloquea el almacenamiento, todo sigue
 * andando como antes: se arranca en «Crear cuenta».
 */
const KNOWN_ACCOUNT_KEY = "ynara.known-account";

/** Anota que en este navegador hay una cuenta: se creó una o se inició sesión. */
export function markKnownAccount(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KNOWN_ACCOUNT_KEY, "1");
  } catch {
    // Almacenamiento bloqueado o lleno: no pasa nada, se pierde solo el atajo.
  }
}

/** Borra la marca: la cuenta dejó de existir. */
export function forgetKnownAccount(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(KNOWN_ACCOUNT_KEY);
  } catch {
    // Igual que arriba.
  }
}

/** ¿Ya se usó una cuenta en este navegador? En el servidor siempre es que no. */
export function hasKnownAccount(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(KNOWN_ACCOUNT_KEY) === "1";
  } catch {
    return false;
  }
}
