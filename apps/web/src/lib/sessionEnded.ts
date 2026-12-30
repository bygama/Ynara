/**
 * «La sesión se cerró sola»: lo anota quien la cierra y lo lee la entrada, para no dejar a la
 * persona ahí sin explicación. Vive en el navegador y no en la pestaña porque salen todas
 * juntas. Se borra al entrar. Guarda un "1", nada de la persona.
 */
const KEY = "ynara.session-ended";

export function noteSessionEnded(ended: boolean): void {
  try {
    if (ended) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    // Almacenamiento bloqueado: se entra igual, sin el aviso.
  }
}

export function hasSessionEnded(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
