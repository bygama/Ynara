/**
 * A dónde se entra después de iniciar sesión: `/hoy`, o el acceso del ícono («Hablar», «Nuevo
 * recordatorio») que se tocó sin sesión. Vive en la pestaña y dura hasta estar adentro.
 */
const KEY = "ynara.entry-path";
const HOME = "/hoy";
const SHORTCUTS = ["/hablar", "/recordar"];

export function saveEntryPath(path: string): void {
  if (!SHORTCUTS.includes(path)) return;
  try {
    window.sessionStorage.setItem(KEY, path);
  } catch {
    // Almacenamiento bloqueado: se entra a Hoy.
  }
}

export function entryPath(): string {
  try {
    const saved = window.sessionStorage.getItem(KEY);
    return saved && SHORTCUTS.includes(saved) ? saved : HOME;
  } catch {
    return HOME;
  }
}

export function clearEntryPath(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Igual que arriba.
  }
}
