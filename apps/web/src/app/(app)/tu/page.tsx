import type { Metadata } from "next";
import { TuView } from "@/features/profile/components/TuView";
import { VosView } from "@/features/profile/components/vos/VosView";
import { FEATURES } from "@/lib/features";

export const metadata: Metadata = {
  title: "Vos",
};

/**
 * Tab **Vos** (build-plan Fase G; la ruta sigue siendo `/tu`): perfil, memoria, a11y y cuenta. La page
 * (server) aporta el título; la vista real es client (`TuView`, hooks + fondo
 * vivo; con el diseño nuevo, `VosView`). El guard del grupo `(app)` exige
 * onboarding completo.
 */
export default function TuPage() {
  return FEATURES.newDesign ? <VosView /> : <TuView />;
}
