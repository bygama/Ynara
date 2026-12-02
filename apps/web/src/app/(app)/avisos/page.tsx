import { notFound } from "next/navigation";
import { AvisosView } from "@/features/today/components/AvisosView";
import { FEATURES } from "@/lib/features";

export const metadata = { title: "Avisos" };

/**
 * Página **Avisos** — anticipaciones proactivas de Ynara.
 * Server component: renderiza el client component `AvisosView`. Los avisos
 * todavía no tienen backend, así que sin `FEATURES.avisos` la ruta no existe.
 */
export default function AvisosPage() {
  if (!FEATURES.avisos) notFound();
  return <AvisosView />;
}
