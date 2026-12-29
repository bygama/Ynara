"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { submitOnboarding } from "@ynara/core/features/onboarding";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { ModeId } from "@/components/ui/modes";
import { ApiError } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { qk } from "@/lib/queryKeys";
import { useA11yStore } from "@/stores/a11y";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";
import { useAboutLaterStore } from "../aboutLater";
import { useCelebrationStore } from "../celebration";
import { type OnboardingDraft, useOnboardingStore } from "../store";

const SESSION_ENDED = "Tu sesión venció. Entrá de nuevo para terminar.";

/** Qué pasó y qué hacer. Nunca el texto del error: puede traer datos o detalles del servidor. */
export function saveErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 401) return SESSION_ENDED;
  // Sin red, `fetch` falla con un TypeError.
  if (err instanceof TypeError) {
    return "No pude guardar tus datos. Fijate si tenés conexión y probá de nuevo.";
  }
  return "No pude guardar tus datos. Probá de nuevo en un rato.";
}

/** ¿Contó algo de cómo viene o de sí? Eso es lo que la bienvenida corta deja para después. */
function toldAbout(d: OnboardingDraft): boolean {
  return Boolean(
    d.mood.length ||
      d.moodFreeText ||
      d.dedication ||
      d.studyWhat ||
      d.workWhat ||
      d.purpose ||
      d.interests,
  );
}

type Returns = {
  /** Llamar desde el último paso al submit. Dispara el flujo entero. */
  complete: () => void;
  /** True mientras el POST corre. UI puede deshabilitar el botón. */
  isPending: boolean;
  /** True una vez que la mutation pasó. UI cambia a CelebrationOutro. */
  isCelebrating: boolean;
  /** Mensaje de error si la mutation falla. */
  error: string | null;
};

/**
 * Orquesta el cierre del onboarding:
 *  1. `submitOnboarding` (@ynara/core): valida el draft con `OnboardingIntakeSchema`
 *     y manda el intake completo a `POST /v1/onboarding` (ADR-026). Lógica
 *     compartida con mobile (única fuente de verdad, testeada en core); el
 *     contrato del backend vive en su docstring.
 *  2. Traslada datos al `useUserStore`.
 *  3. Resetea el draft del onboarding.
 *  4. Abre la ventana de celebración (`useCelebrationStore`) para que la UI
 *     monte `CelebrationOutro` y el layout de `/onboarding` no redirija.
 *  5. Cuando `CelebrationOutro` llama `triggerOutroComplete()`, navega
 *     a `/hoy?welcome=true` (la tab Hoy del app shell; el query param dispara
 *     el toast de bienvenida que `HoyView` consume y limpia).
 *
 * El a11y vive en `useA11yStore` (D3), no en el draft.
 */
export function useCompleteOnboarding(): Returns & {
  /** Callback para que `CelebrationOutro` cierre la navegación al desmontar. */
  triggerOutroComplete: () => void;
} {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const isCelebrating = useCelebrationStore((s) => s.celebrating);

  const draft = useOnboardingStore.getState;
  const a11y = useA11yStore.getState;

  const mutation = useMutation({
    // El armado/validación/PATCH vive en `submitOnboarding` (@ynara/core), única
    // fuente de verdad compartida con mobile (testeada en core). El `onSuccess`
    // de abajo es lo específico de web (commit al user store, invalidación de
    // caches, celebración, navegación).
    mutationFn: () =>
      submitOnboarding({
        draft: draft(),
        a11y: {
          textSize: a11y().textSize,
          highContrast: a11y().highContrast,
          motion: a11y().motion,
        },
      }),
    onSuccess: (data) => {
      const d = draft();
      if (!d.authedUserId || !d.authedToken) {
        setError(SESSION_ENDED);
        return;
      }
      // El onboarding solo crea cuentas reales (signup/login). El backend
      // hardcodea is_ephemeral=False y el front no consume ese flag.
      useUserStore.getState().setAuth({
        userId: d.authedUserId,
        token: d.authedToken,
        refreshToken: d.authedRefreshToken,
      });
      useUserStore.getState().setDisplayName(data.displayName);
      useUserStore.getState().setMood(data.mood, data.moodFreeText ?? "");
      useUserStore.getState().setInterestedModes(data.interestedModes as ModeId[]);
      // Sembrar el modo activo global con el PRIMER modo de interés elegido en el
      // onboarding. Sin esto, el override de `useActiveModeStore` nunca se siembra
      // y `useActiveMode` cae siempre a `interestedModes[0]` por derivación; el
      // resultado visible era que el modo activo arrancaba fijo en 'productividad'.
      const [primary] = data.interestedModes;
      if (primary) useActiveModeStore.getState().setMode(primary as ModeId);
      // Sobre-vos: ahora viaja en el intake (`about`) pero el backend lo descarta
      // hasta G4 (memoria, SAGRADO), así que sigue siendo client-side acá. Se lee
      // del draft (no del payload) porque el commit al user store es local.
      useUserStore.getState().setProfileContext({
        dedication: d.dedication,
        studyWhat: d.studyWhat,
        workWhat: d.workWhat,
        purpose: d.purpose,
        interests: d.interests,
      });
      // En el diseño de siempre ya se le preguntó, y no quiso.
      if (FEATURES.newDesign && !toldAbout(d)) useAboutLaterStore.getState().add(d.authedUserId);
      // La celebración se abre ANTES de marcar el onboarding completo: el layout
      // de `/onboarding` redirige a `/hoy` a todo user completo, salvo durante el
      // outro. En otro orden, el layout desmonta el outro y pierde el toast (#180).
      useCelebrationStore.getState().start();
      useUserStore.getState().completeOnboarding();
      useOnboardingStore.getState().reset();
      // El perfil "me" vive en el user store (no hay query "me" en core), pero
      // este onSuccess cruza el borde de identidad: limpiamos los caches por
      // usuario (hoy/agenda/memoria/sesiones) para que las vistas a las que el
      // user navega tras el outro pidan datos frescos en vez de mostrar cache de
      // un estado previo. Invalidación por prefijo (TanStack matchea por inicio).
      queryClient.invalidateQueries({ queryKey: qk.today.tasks() });
      queryClient.invalidateQueries({ queryKey: qk.today.suggestions() });
      queryClient.invalidateQueries({ queryKey: qk.today.recap() });
      queryClient.invalidateQueries({ queryKey: qk.agenda.all() });
      queryClient.invalidateQueries({ queryKey: qk.memory.all() });
      queryClient.invalidateQueries({ queryKey: qk.sessions.all() });
    },
    onError: (err) => setError(draft().authedToken ? saveErrorMessage(err) : SESSION_ENDED),
  });

  const complete = useCallback(() => {
    setError(null);
    mutation.mutate();
  }, [mutation]);

  const triggerOutroComplete = useCallback(() => {
    router.replace("/hoy?welcome=true");
  }, [router]);

  return {
    complete,
    isPending: mutation.isPending,
    isCelebrating,
    error,
    triggerOutroComplete,
  };
}
