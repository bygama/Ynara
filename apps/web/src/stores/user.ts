import { createUserStore } from "@ynara/core/stores";
import { clientStorage } from "@/lib/clientStorage";

const KEY = "ynara.user";

// La sesión vivía en sessionStorage hasta el 12/2026: al pasar a localStorage, una
// sesión abierta se muda una sola vez, antes de que el store se hidrate, así nadie
// tiene que volver a entrar. Si localStorage ya tiene una, gana esa.
if (typeof window !== "undefined") {
  try {
    const legacy = window.sessionStorage.getItem(KEY);
    if (legacy !== null) {
      if (window.localStorage.getItem(KEY) === null) window.localStorage.setItem(KEY, legacy);
      window.sessionStorage.removeItem(KEY);
    }
  } catch {
    // storage bloqueado o modo privado restrictivo
  }
}

// Instancia web del store de usuario (ADR-012): la lógica vive en @ynara/core;
// acá se inyecta el storage SSR-safe sobre localStorage. La sesión sobrevive a
// cerrar la pestaña y a cerrar la app instalada (PWA), donde sessionStorage se
// borra en cada apertura; dura lo que dura el refresh token (30 días, ADR-015) y
// se corta al salir o al revocarse. Se mantiene el import `@/stores/user` estable.
export const useUserStore = createUserStore(clientStorage);

// Todas las pestañas (y la app instalada) comparten esta sesión, pero cada una la
// carga en memoria una sola vez. Si otra la renueva o la cierra, esta se pone al
// día: sin esto, una pestaña con el refresh token ya gastado lo reusa (el backend
// lo toma como robo y revoca la familia entera) o pisa la sesión de la otra al
// guardar cualquier cambio del store.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) void useUserStore.persist.rehydrate();
  });
}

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
