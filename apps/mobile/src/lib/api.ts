import { configureApi } from "@ynara/core/api";
import { refreshAuthToken } from "@ynara/core/features/auth";
import { useUserStore } from "@/stores/user";
import { env, shouldEnableMocks } from "./env";
import { clearMobileSession } from "./session";

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

let mockFetchPromise: Promise<FetchFn> | null = null;

// Carga diferida de los handlers de desarrollo. El guard `__DEV__` literal en
// el call-site permite que Metro elimine estos módulos en builds de release.
function loadMockFetch(): Promise<FetchFn> {
  if (!mockFetchPromise) {
    mockFetchPromise = Promise.all([
      import("@/features/agenda/mocks"),
      import("@/features/memory/mocks"),
      import("@/features/profile/mocks"),
      import("@/features/today/mocks"),
    ])
      .then<FetchFn>(([agenda, memory, profile, today]) => (input, init) => {
        const mem = memory.memoryMockResponse(input, init);
        if (mem) return Promise.resolve(mem);
        const ag = agenda.agendaMockResponse(input, init);
        if (ag) return Promise.resolve(ag);
        const prof = profile.profileMockResponse(input, init);
        if (prof) return Promise.resolve(prof);
        return today.todayMockFetch(input, init);
      })
      .catch((error: unknown) => {
        mockFetchPromise = null;
        throw error;
      });
  }
  return mockFetchPromise;
}

const lazyMockFetch: FetchFn = async (input, init) => {
  const impl = await loadMockFetch();
  return impl(input, init);
};

// Wiring de plataforma (ADR-012): el cliente HTTP vive en @ynara/core; mobile
// le inyecta su base URL (EXPO_PUBLIC_API_URL) y su token (del user store, que
// persiste en SecureStore). El side-effect corre al importar este módulo.
configureApi({
  baseUrl: env.EXPO_PUBLIC_API_URL,
  getToken: () => useUserStore.getState().token,
  refreshSession: async () => {
    const rt = useUserStore.getState().refreshToken;
    if (!rt) return null;
    try {
      const next = await refreshAuthToken(rt);
      useUserStore.getState().setTokens({
        token: next.access_token,
        refreshToken: next.refresh_token,
      });
      return next.access_token;
    } catch {
      return null;
    }
  },
  onUnauthorized: () => {
    if (useUserStore.getState().token === null) return;
    clearMobileSession(undefined, { revokeRemote: false });
  },
  ...(__DEV__ && shouldEnableMocks ? { fetchImpl: lazyMockFetch } : {}),
});

export { ApiError, api } from "@ynara/core/api";
