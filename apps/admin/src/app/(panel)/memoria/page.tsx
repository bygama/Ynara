import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/PageHeader";
import { MoatScreen } from "@/features/moat/components/MoatScreen";

export const metadata: Metadata = { title: "Memoria" };

/**
 * Memoria · "/memoria": cuánto recuerda Ynara, por tipo. Solo cantidades, fechas y
 * metadata: nunca se descifra el contenido de un recuerdo.
 */
export default function MemoriaPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Memoria"
        lead="Cuánto recuerda Ynara de la gente y cómo crece. Acá nunca se ve qué dice un recuerdo."
        range
      />
      <MoatScreen />
    </section>
  );
}
