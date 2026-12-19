import type { UserOut } from "@ynara/shared-schemas";
import { api } from "../../api";

/**
 * Huso horario del perfil (`users.time_zone`), alineado con el del dispositivo.
 *
 * El backend resuelve «mañana a las 10» y arma el «hoy» con `users.time_zone`, que
 * arranca en `UTC`. El onboarding manda el huso del dispositivo, pero una cuenta que
 * ya existía, o que se abre en otro huso, queda con el que tenía. Por eso, en cada
 * inicio de sesión (y en la web también al abrir la app, porque la sesión persiste), si
 * el huso del dispositivo difiere del guardado, se actualiza.
 *
 * Best-effort: sin UI y sin errores para la persona. Si el PATCH falla, el perfil
 * queda como estaba y se reintenta la próxima vez. El token va
 * explícito: con un Bearer propio el cliente no intenta el refresh ni cierra la
 * sesión ante un 401 (ver `request` en `api/client.ts`).
 */

/** Huso IANA del dispositivo, o `null` si el runtime no lo resuelve. */
export function deviceTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** Los husos que reporta un navegador que oculta el real. */
function isHiddenZone(timeZone: string): boolean {
  return timeZone === "UTC" || timeZone.startsWith("Etc/");
}

/**
 * Manda `PATCH /v1/users/me` con el huso del dispositivo si difiere del de `me`.
 * Nunca rechaza: el caller la dispara sin esperarla.
 */
export async function syncTimeZone(me: Pick<UserOut, "time_zone">, token: string): Promise<void> {
  const timeZone = deviceTimeZone();
  if (!timeZone || timeZone === me.time_zone) return;
  // Un navegador que esconde el huso (Firefox con resistFingerprinting, Tor) dice
  // UTC: no pisa un huso real que el perfil ya tiene.
  if (isHiddenZone(timeZone) && me.time_zone && !isHiddenZone(me.time_zone)) return;
  try {
    await api.patch<unknown>(
      "/v1/users/me",
      { time_zone: timeZone },
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch {
    // Best-effort (ver arriba): se vuelve a intentar la próxima vez.
  }
}
