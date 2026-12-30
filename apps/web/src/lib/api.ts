import { ApiError, configureApi } from "@ynara/core/api";
import { refreshAuthToken } from "@ynara/core/features/auth";
import { useUserStore } from "@/stores/user";
import { env } from "./env";
import { handleWebUnauthorized } from "./session";
import { markSessionChange, sessionChangeSettled } from "./sessionChange";

function readPersistedSessionField(field: "userId" | "token" | "refreshToken"): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("ynara.user");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      state?: { userId?: string | null; token?: string | null; refreshToken?: string | null };
    };
    return parsed?.state?.[field] ?? null;
  } catch {
    return null;
  }
}

// Wiring de plataforma (ADR-012): el cliente HTTP vive en @ynara/core; la web
// le inyecta su base URL (env público), su token provider (del user store),
// el flujo de refresh token y el manejo de 401. El side-effect corre al importar
// este módulo, antes de cualquier request.
configureApi({
  baseUrl: env.NEXT_PUBLIC_API_URL,
  getToken: () => {
    const fromStore = useUserStore.getState().token;
    if (fromStore) return fromStore;
    // Fallback anti-race de hidratación: cubre únicamente la ventana entre el
    // primer render y la rehidratación desde localStorage.
    return readPersistedSessionField("token");
  },
  refreshSession: async () => {
    // Otra pestaña pudo haber renovado la sesión antes de que llegue su evento
    // `storage`: si el refresh guardado no es el de memoria, se adopta ese en vez
    // de gastar uno viejo (reusarlo revoca la familia en el backend).
    const inMemory = useUserStore.getState().refreshToken;
    const stored = readPersistedSessionField("refreshToken");
    if (inMemory && stored && stored !== inMemory) {
      await useUserStore.persist.rehydrate();
      const adopted = useUserStore.getState().token;
      if (adopted) return adopted;
    }
    const rt = useUserStore.getState().refreshToken ?? stored;
    if (!rt) return null;
    // Si mientras tanto la sesión cambió (contraseña nueva, salir, otra pestaña), manda la
    // guardada: lo que traiga este pedido ya es viejo.
    const replaced = async () => {
      await useUserStore.persist.rehydrate();
      return useUserStore.getState().refreshToken !== rt;
    };
    try {
      const next = await refreshAuthToken(rt);
      if (await replaced()) return useUserStore.getState().token;
      useUserStore.getState().setTokens({
        token: next.access_token,
        refreshToken: next.refresh_token,
      });
      return next.access_token;
    } catch (error) {
      if (await replaced()) return useUserStore.getState().token;
      // Solo el 401 dice que la sesión no va más. Sin red, con 429 o 5xx sigue sirviendo.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
      // O la cortó un cambio de contraseña que está por guardar los tokens nuevos.
      await sessionChangeSettled();
      return (await replaced()) ? useUserStore.getState().token : null;
    }
  },
  getSessionOwner: () => useUserStore.getState().userId ?? readPersistedSessionField("userId"),
  onSessionChange: markSessionChange,
  onUnauthorized: async (rejected) => {
    // Un cambio de contraseña en curso pudo cortar un token recién renovado: con los nuevos
    // guardados, la sesión sigue.
    await sessionChangeSettled();
    await useUserStore.persist.rehydrate();
    if (rejected !== undefined && useUserStore.getState().token !== rejected) return;
    handleWebUnauthorized();
  },
});

export {
  ApiError,
  api,
  applyAuthHeader,
  notifyUnauthorized,
  SessionChangedError,
  tryRefreshSession,
} from "@ynara/core/api";
