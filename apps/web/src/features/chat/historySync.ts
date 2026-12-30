import { isInFlight, TURN_GRACE_MS } from "@ynara/core/features/chat";
import { useUserStore } from "@/stores/user";
import { useBackendSessionStore } from "./backendSessions";
import { useChatStore } from "./store";

/**
 * Mantiene el historial al día con las otras pestañas; devuelve cómo dejar de hacerlo.
 * Si otra cerró la sesión o entró con otra cuenta, las charlas que quedan en memoria acá ya
 * no son de quien está adentro: se van antes de que algo las vuelva a guardar. Con un turno
 * abierto en otra, se vuelve a leer pasado su plazo: si esa pestaña murió, nadie va a avisar
 * que ya no sigue. Releer no escribe. Lo monta `AutoModeFlag`, con la app.
 */
export function syncHistory(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchOpenTurns = () => {
    clearTimeout(timer);
    const open = Object.values(useChatStore.getState().messages).some((l) => l.some(isInFlight));
    if (open) timer = setTimeout(reload, TURN_GRACE_MS);
  };
  const reload = () => {
    void useChatStore.persist.rehydrate();
    watchOpenTurns();
  };
  watchOpenTurns();
  const onStorage = (event: StorageEvent) => {
    if (event.key === useChatStore.persist.getOptions().name) reload();
  };
  window.addEventListener("storage", onStorage);
  const unwatchUser = useUserStore.subscribe((state, previous) => {
    if (state.userId === previous.userId) return;
    reload();
    void useBackendSessionStore.persist.rehydrate();
  });
  return () => {
    clearTimeout(timer);
    window.removeEventListener("storage", onStorage);
    unwatchUser();
  };
}
