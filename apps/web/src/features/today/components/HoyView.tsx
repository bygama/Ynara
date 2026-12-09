"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { HeroReveal } from "@/components/ui/HeroReveal";
import { LivingField } from "@/components/ui/LivingField";
import { Toast } from "@/components/ui/Toast";
import { useActiveMode } from "@/hooks/useActiveMode";
import { FEATURES } from "@/lib/features";
import { useUserStore } from "@/stores/user";
import { useToday } from "../useToday";
import { AnticipationsSection } from "./AnticipationsSection";
import { CheckinSection } from "./CheckinSection";
import { HoyHeader } from "./HoyHeader";
import { HoyHub } from "./HoyHub";
import { OfflineBanner } from "./OfflineBanner";
import { PrioritiesSection } from "./PrioritiesSection";
import { RecapSection } from "./RecapSection";
import { SuggestionsSection } from "./SuggestionsSection";

// El flag de bienvenida sale de `window.location.search`, que no existe en SSR.
// Leerlo vía useSyncExternalStore lo mantiene SSR-safe sin el render extra vacío
// de un useState+useEffect de montaje: el snapshot de server es `false` (matchea
// el HTML del server, sin hydration mismatch en `/hoy?welcome=true`) y el del
// cliente lee el query param real. Sin suscripción, pero el snapshot se relee en
// cada render: la URL se limpia recién al cerrar el toast (abajo), porque si se
// limpiara al montar, el re-render que dispara el router de Next lo apagaría.
const noopSubscribe = () => () => {};
const getWelcomeFromUrl = () =>
  new URLSearchParams(window.location.search).get("welcome") === "true";
const getWelcomeServerSnapshot = () => false;

/**
 * Vista **Hoy** — la home real de la app (wireframe 06, build-plan Fase E):
 * header + Prioridades + Sugerencias + Recap, que son las secciones con datos
 * del backend. Anticipaciones y check-in todavía no lo tienen y solo se montan
 * con su flag (`FEATURES`). El fondo es el campo vivo (`LivingField`, variante
 * `aurora`: ondas que fluyen + atmósfera, DESIGN.md §2.2), teñido por el modo
 * activo del usuario.
 *
 * El modo y el nombre salen del onboarding (`useUserStore`); `now` sale de
 * `useToday`: fijo dentro del día (sin drift en la fecha del header ni en el
 * día de cada prioridad) y al día siguiente si la vista queda abierta pasada
 * la medianoche.
 */
export function HoyView() {
  const displayName = useUserStore((s) => s.displayName);
  const activeMode = useActiveMode();
  const now = useToday();

  // Toast de bienvenida tras el onboarding (`CelebrationOutro` navega a
  // `/hoy?welcome=true`): una sola vez, leyendo el query param SSR-safe (sin
  // useSearchParams para no forzar un Suspense boundary ni romper el prerender).
  const welcomeFromUrl = useSyncExternalStore(
    noopSubscribe,
    getWelcomeFromUrl,
    getWelcomeServerSnapshot,
  );
  // El dismiss del toast es estado local que pisa el flag de la URL.
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  const showWelcome = welcomeFromUrl && !welcomeDismissed;

  // Al cerrarse el toast se limpia el query param, sin recargar: un reload o un
  // link copiado después ya no repite la bienvenida.
  const dismissWelcome = useCallback(() => {
    setWelcomeDismissed(true);
    const params = new URLSearchParams(window.location.search);
    if (params.get("welcome") === "true") {
      params.delete("welcome");
      const qs = params.toString();
      window.history.replaceState(null, "", qs ? `/hoy?${qs}` : "/hoy");
    }
  }, []);

  return (
    <div className="relative isolate flex min-h-full flex-col">
      {/* Fondo vivo de Hoy (aurora): vive absolute dentro del área de scroll
          del shell — nunca fixed, que se escapa del stacking `isolate` del
          AppShell (DESIGN.md §16 #5). */}
      <LivingField variant="aurora" modeId={activeMode} />

      {/* Entrada del hero (momento-firma GSAP, §16 #7): el header y cada
          sección entran con un stagger sutil. `data-hero-reveal` marca los
          bloques que se revelan; el banner y el toast quedan afuera (uno es
          condicional, el otro es overlay). Sin motion, todo aparece directo. */}
      <HeroReveal className="mx-auto flex w-full max-w-[calc(var(--col)+3rem)] flex-1 flex-col gap-8 px-6 pb-8 pt-10">
        <OfflineBanner />
        <div data-hero-reveal>
          <HoyHeader displayName={displayName} activeMode={activeMode} now={now} />
        </div>
        {/* Hub de accesos (mobile): Memoria/Avisos/Buscar, enterrados en «Vos». */}
        <div data-hero-reveal>
          <HoyHub />
        </div>
        {FEATURES.avisos ? (
          <div data-hero-reveal>
            <AnticipationsSection />
          </div>
        ) : null}
        <div data-hero-reveal>
          <PrioritiesSection now={now} />
        </div>
        <div data-hero-reveal>
          <SuggestionsSection />
        </div>
        {FEATURES.checkin ? (
          <div data-hero-reveal>
            <CheckinSection now={now} />
          </div>
        ) : null}
        <div data-hero-reveal>
          <RecapSection />
        </div>

        <Toast
          message="Listo, ya podés arrancar."
          visible={showWelcome}
          onDismiss={dismissWelcome}
          variant="success"
        />
      </HeroReveal>
    </div>
  );
}
