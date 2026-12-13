import type { Metadata } from "next";
import { Suspense } from "react";
import { AgendaView } from "@/features/agenda/components/AgendaView";
import { AgendaScreen } from "@/features/agenda/nuevo/AgendaScreen";
import { FEATURES } from "@/lib/features";

export const metadata: Metadata = {
  title: "Agenda",
};

/**
 * Tab **Agenda** (build-plan Fase F): el día/semana de bloques horarios. La page
 * (server) aporta el título; la vista real es client (`AgendaView`, hooks +
 * fondo vivo). El guard del grupo `(app)` exige onboarding completo.
 *
 * Con el diseño nuevo (`FEATURES.newDesign`) va `AgendaScreen`: la tira de días y
 * el hilo. Lee `?evento=` con `useSearchParams`, por eso va dentro de un Suspense.
 */
export default function AgendaPage() {
  if (FEATURES.newDesign) {
    return (
      <Suspense fallback={null}>
        <AgendaScreen />
      </Suspense>
    );
  }
  return <AgendaView />;
}
