/**
 * Las cuentas que tienen los avisos prendidos en este navegador. Cuando el servidor cierra la
 * sesión se borra la suscripción: con esto, al volver a entrar la misma cuenta, vuelven solos.
 * Se olvida al apagarlos y al salir a mano. Solo ids; si no se puede guardar, hay que
 * prenderlos de nuevo en Vos.
 */
const KEY = "ynara.push.accounts";

function read(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function hadPushOn(userId: string | null): boolean {
  return userId !== null && read().includes(userId);
}

export function rememberPush(userId: string | null, on: boolean): void {
  if (userId === null) return;
  const others = read().filter((id) => id !== userId);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(on ? [...others, userId] : others));
  } catch {
    // Almacenamiento bloqueado: se pierde solo la vuelta automática.
  }
}
