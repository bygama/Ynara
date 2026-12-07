import { createUserStore } from "@ynara/core/stores";
import { sessionClientStorage } from "@/lib/clientStorage";

// Limpieza best-effort de residuos previos en localStorage al migrar a sessionStorage.
if (typeof window !== "undefined") {
  try {
    window.localStorage.removeItem("ynara.user");
  } catch {
    // storage bloqueado o modo privado restrictivo
  }
}

// Instancia web del store de usuario (ADR-012): la lógica vive en @ynara/core;
// acá se inyecta el storage SSR-safe sobre sessionStorage para que la sesión
// caduque al cerrar la pestaña. Se mantiene el import `@/stores/user` estable.
export const useUserStore = createUserStore(sessionClientStorage);

export type { UserProfile } from "@ynara/core/stores";

// Solo desarrollo local: con NEXT_PUBLIC_DEV_SKIP_AUTH=true se entra directo al
// app shell, sin login ni onboarding, con una sesión de mentira que aceptan los
// mocks de MSW. No corre en un build de producción.
if (
  typeof window !== "undefined" &&
  process.env.NODE_ENV !== "production" &&
  process.env.NEXT_PUBLIC_DEV_SKIP_AUTH === "true" &&
  useUserStore.getState().token === null
) {
  const user = useUserStore.getState();
  user.setAuth({ userId: "dev-user", token: "dev-token", refreshToken: "dev-refresh" });
  user.setDisplayName("Mateo");
  user.setInterestedModes(["productividad", "estudio", "bienestar", "vida", "memoria"]);
  user.completeOnboarding();
}
