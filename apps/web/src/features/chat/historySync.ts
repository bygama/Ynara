import { useUserStore } from "@/stores/user";
import { useChatStore } from "./store";

/**
 * Mantiene el historial al día con las otras pestañas; devuelve cómo dejar de hacerlo.
 * Cada pestaña guarda el historial entero: sin releer lo que escribió otra, la próxima
 * escritura de esta lo pisa. Y si la otra cerró la sesión o entró con otra cuenta, las
 * charlas que quedan en memoria acá ya no son de quien está adentro: se van antes de que
 * algo las vuelva a guardar. Releer no escribe. Lo monta `AutoModeFlag`, con la app.
 */
export function syncHistory(): () => void {
  const reload = () => void useChatStore.persist.rehydrate();
  const onStorage = (event: StorageEvent) => {
    if (event.key === useChatStore.persist.getOptions().name) reload();
  };
  window.addEventListener("storage", onStorage);
  const unwatchUser = useUserStore.subscribe((state, previous) => {
    if (state.userId !== previous.userId) reload();
  });
  return () => {
    window.removeEventListener("storage", onStorage);
    unwatchUser();
  };
}
