import { syncTimeZone } from "@ynara/core/features/profile";
import { useEffect } from "react";
import { useUserStore } from "@/stores/user";
import { useMe } from "./api";

/**
 * Alinea el huso del perfil con el del navegador al abrir la app. El inicio de sesión
 * también lo hace, pero la sesión persiste y casi nadie vuelve a pasar por ahí: sin esto,
 * una cuenta que quedó en `UTC` agenda y avisa tres horas corrido para siempre.
 *
 * Una vez por carga: vuelve a correr solo si cambia el huso del perfil o se entra de nuevo. Si el
 * PATCH falla, se reintenta la próxima vez que se abre (`syncTimeZone` no avisa).
 */
export function useSyncTimeZone(signedIn: boolean): void {
  const timeZone = useMe({ enabled: signedIn }).data?.time_zone;
  useEffect(() => {
    if (!signedIn || timeZone === undefined) return;
    // El token se lee acá, no en el render: cargar el perfil pudo haberlo renovado.
    const { token } = useUserStore.getState();
    if (token) void syncTimeZone({ time_zone: timeZone }, token);
  }, [signedIn, timeZone]);
}
