import type { QueryClient } from "@tanstack/react-query";
import { clearSession } from "@ynara/core/features/auth";
import { useBackendSessionStore } from "@/features/chat/backendSessions";
import { clearAllDrafts } from "@/features/chat/drafts";
import { useChatStore } from "@/features/chat/store";
import { useOnboardingStore } from "@/features/onboarding/store";
import { rememberPush } from "@/features/push/remembered";
import { pushDevice } from "@/features/push/usePush";
import { useAvisosStore } from "@/features/today/avisosStore";
import { useActiveModeStore } from "@/stores/mode";
import { useShowReasoningStore } from "@/stores/showReasoning";
import { useUserStore } from "@/stores/user";
import { noteSessionEnded } from "./sessionEnded";

type QueryClientLike = Pick<QueryClient, "clear">;

let activeQueryClient: QueryClientLike | undefined;

/** Registra el `QueryClient` activo para limpiarlo ante 401 fuera de React. */
export function registerWebQueryClient(client: QueryClientLike): void {
  activeQueryClient = client;
}

export type ClearWebSessionOptions = {
  /** Si es `true` (default), revoca la sesión en el servidor best-effort. */
  revokeRemote?: boolean;
  /**
   * La cerró el servidor y no la persona: los avisos vuelven solos cuando entre de nuevo.
   * Default `false`.
   */
  forced?: boolean;
};

/**
 * Limpieza centralizada de sesión en web.
 *
 * Revoca la sesión en el servidor (best-effort), apaga los avisos de este dispositivo
 * y borra todos los stores con datos del usuario más la caché de TanStack Query. Mantiene `useA11yStore` y
 * `useThemeStore` porque guardan preferencias del dispositivo.
 */
export function clearWebSession(
  queryClient?: QueryClientLike,
  options?: ClearWebSessionOptions,
): void {
  const client = queryClient ?? activeQueryClient;
  // Los avisos son de la cuenta: sin esto, el texto de los recordatorios seguiría
  // llegando a un dispositivo sin sesión. Best-effort y sin esperar: la suscripción se
  // borra acá, y el DELETE sale con el token que se va (si el servidor no lo recibe, el
  // push service le contesta 410 y la borra él).
  void pushDevice.forget(useUserStore.getState().token);
  if (!options?.forced) rememberPush(useUserStore.getState().userId, false);
  clearSession({
    getToken: () => useUserStore.getState().token,
    revokeRemote: options?.revokeRemote ?? true,
    resetStores: () => {
      // Las charlas antes que la cuenta: vaciarlas se escribe con su dueño todavía
      // adentro, y ninguna pestaña las encuentra sin sesión.
      useChatStore.getState().reset();
      useBackendSessionStore.getState().reset();
      useUserStore.getState().reset();
      useActiveModeStore.getState().reset();
      useAvisosStore.getState().reset();
      useOnboardingStore.getState().reset();
      useShowReasoningStore.getState().reset();
      clearAllDrafts();
    },
    clearQueryCache: () => {
      client?.clear();
    },
  });
}

/**
 * Maneja una sesión rechazada por el servidor (401 sin recuperación posible):
 * limpia el estado local sin intentar revocación remota y redirige a
 * `/onboarding`, donde la entrada explica qué pasó. Idempotente cuando el token ya fue
 * vaciado por otro 401.
 */
export function handleWebUnauthorized(queryClient?: QueryClientLike): void {
  if (useUserStore.getState().token === null) return;
  clearWebSession(queryClient, { revokeRemote: false, forced: true });
  noteSessionEnded(true);
  if (typeof window !== "undefined" && window.location.pathname !== "/onboarding") {
    window.location.assign("/onboarding");
  }
}
