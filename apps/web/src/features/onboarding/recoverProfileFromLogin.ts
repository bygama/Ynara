import type { LoginResult } from "@ynara/core/features/auth";
import { deriveProfileHydration, syncTimeZone } from "@ynara/core/features/profile";
import { DEFAULT_THEME } from "@/lib/defaultTheme";
import { FEATURES } from "@/lib/features";
import { applyA11yClasses, useA11yStore } from "@/stores/a11y";
import { applyThemeClass, useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";

/**
 * G3b — recupera el perfil de un usuario que ya onboardeó al loguear en un
 * dispositivo nuevo, sin rehacer el onboarding. Hidrata el user store + a11y
 * desde el `UserOut` del login con política **gap-fill** (`deriveProfileHydration`
 * de @ynara/core, fuente de verdad compartida con mobile): solo rellena lo que
 * está vacío/default localmente, nunca pisa un cambio local. Imperativo
 * (getState/setState) porque corre en el `onSuccess` de la mutation, no en render.
 *
 * También alinea el huso del perfil con el del navegador (`syncTimeZone`), una vez
 * por inicio de sesión: sin esto, una cuenta que quedó en `UTC` agenda «a las 10»
 * tres horas corrido. Sin esperarlo y sin UI: si falla, la persona no se entera.
 *
 * Con el diseño nuevo, también el tema que viaja con la cuenta (lo guarda «Vos»):
 * se adopta solo si este dispositivo sigue en el de fábrica, como la a11y. Con el
 * interruptor apagado no se toca: `preferences.theme` solo lo escribe el «Vos»
 * nuevo y la app de siempre tiene su propio tema por dispositivo, así que adoptarlo
 * cambiaría algo visible en la app de siempre. Los demás ajustes de la cuenta
 * (manos libres, leer respuestas, velocidad de la voz, pausa de la memoria) no
 * tienen store local: los leen de `me` quienes los usan (Vos, el chat, la voz).
 */
export function recoverProfileFromLogin(session: LoginResult): void {
  const userStore = useUserStore.getState();
  userStore.setAuth({
    userId: session.userId,
    token: session.token,
    refreshToken: session.refreshToken,
  });

  void syncTimeZone(session.user, session.token);

  // Se calcula ANTES de aplicar: `local` refleja el estado del dispositivo
  // (vacío/default en uno nuevo → se adopta todo del backend).
  const localTheme = useThemeStore.getState().theme;
  const hydration = deriveProfileHydration({
    local: userStore,
    localA11y: useA11yStore.getState(),
    // Sin `localTheme` no se propone tema: así queda la app de siempre.
    localTheme: FEATURES.newDesign
      ? { theme: localTheme, isDefault: localTheme === DEFAULT_THEME }
      : undefined,
    me: session.user,
  });

  if (hydration.user.displayName !== undefined) {
    userStore.setDisplayName(hydration.user.displayName);
  }
  if (hydration.user.interestedModes !== undefined) {
    userStore.setInterestedModes(hydration.user.interestedModes);
  }

  const a11yStore = useA11yStore.getState();
  if (hydration.a11y.textSize !== undefined) a11yStore.setTextSize(hydration.a11y.textSize);
  if (hydration.a11y.highContrast !== undefined) {
    a11yStore.setHighContrast(hydration.a11y.highContrast);
  }
  if (hydration.a11y.motion !== undefined) a11yStore.setMotion(hydration.a11y.motion);
  // Aplicar al <html> el a11y resultante (web-specific; espeja TuView/A11yStep).
  const a11y = useA11yStore.getState();
  applyA11yClasses({
    textSize: a11y.textSize,
    highContrast: a11y.highContrast,
    motion: a11y.motion,
  });

  if (hydration.settings.theme !== undefined) {
    useThemeStore.getState().setTheme(hydration.settings.theme);
    applyThemeClass({ theme: hydration.settings.theme });
  }

  // Marcar el onboarding como completo (gate del routing en `(app)` layout). Se
  // usa `setState` directo en vez de `completeOnboarding()` a propósito: esa
  // acción stampea `onboardedAt: Date.now()` —sería la fecha del login en ESTE
  // dispositivo, no la del onboarding real, que el `UserOut` no trae—, así que se
  // deja `onboardedAt` como está (null) en vez de falsear el dato.
  useUserStore.setState({ onboardingCompleted: true });
}
