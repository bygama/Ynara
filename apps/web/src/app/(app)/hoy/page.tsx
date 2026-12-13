import { Suspense } from "react";
import { HoyView } from "@/features/today/components/HoyView";
import { HoyScreen } from "@/features/today/nuevo/HoyScreen";
import { FEATURES } from "@/lib/features";

/**
 * Tab **Hoy** — la home real de la app, dentro del app shell (build-plan
 * §3.1 / Fase A). Renderiza el dashboard Hoy (header + prioridades del día;
 * sugerencias y recap se suman en E3/E4). El título lo aporta el layout.
 *
 * `onboardingCompleted` lo marca el cierre del onboarding (`useCompleteOnboarding`)
 * antes del outro, y `CelebrationOutro` navega acá con `?welcome=true` (el guard
 * del grupo `(app)` exige `onboardingCompleted` antes de montar esta vista).
 *
 * Con el diseño nuevo (`FEATURES.newDesign`) va `HoyScreen`: lo próximo, el hilo
 * del día y los pendientes. Lee `?pendiente=` con `useSearchParams`, por eso va
 * dentro de un Suspense.
 */
export default function HoyPage() {
  if (FEATURES.newDesign) {
    return (
      <Suspense fallback={null}>
        <HoyScreen />
      </Suspense>
    );
  }
  return <HoyView />;
}
