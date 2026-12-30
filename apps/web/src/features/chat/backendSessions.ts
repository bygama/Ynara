import { createBackendSessionStore } from "@ynara/core/features/chat";
import { clientStorage } from "@/lib/clientStorage";
import { chatAccount } from "./store";

/**
 * Instancia web del store de mapeo `localSessionId → backendSessionId` (ADR-016):
 * la lógica vive en `@ynara/core`; acá se inyecta el storage sobre localStorage
 * (`clientStorage`) para que el mapeo sobreviva un refresh. El porqué del mapeo
 * (el backend 404ea ids de sesión que no creó él) está documentado en el factory
 * de core.
 */
export const useBackendSessionStore = createBackendSessionStore(clientStorage, chatAccount);

// Como las charlas (`historySync`): la otra pestaña también anota acá la sesión de cada
// una. Al escribir se unen; esto las trae cuando la otra escribe.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === useBackendSessionStore.persist.getOptions().name) {
      void useBackendSessionStore.persist.rehydrate();
    }
  });
}
