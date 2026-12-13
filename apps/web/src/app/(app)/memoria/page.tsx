import type { Metadata } from "next";
import { Suspense } from "react";
import { MemoriaView } from "@/features/memory/components/MemoriaView";
import { MemoryView } from "@/features/memory/components/MemoryView";
import { FEATURES } from "@/lib/features";

export const metadata: Metadata = {
  title: "Memoria",
};

/**
 * Sub-vista **Memoria** (timeline). Conecta al backend REAL `GET /v1/memory`
 * (build-plan Fase C1): lista cronológica, filtros por capa, estados
 * loading/empty/error. La página queda como server component (para exportar
 * `metadata`) y delega la interactividad al client `MemoryView`.
 *
 * Con el diseño nuevo, la red (`MemoriaView`), que abre la hoja del recuerdo
 * desde `?recuerdo=&capa=`: lee la URL con `useSearchParams`, por eso va dentro
 * de un `Suspense`.
 */
export default function MemoriaPage() {
  if (FEATURES.newDesign) {
    return (
      <Suspense fallback={null}>
        <MemoriaView />
      </Suspense>
    );
  }
  return <MemoryView />;
}
