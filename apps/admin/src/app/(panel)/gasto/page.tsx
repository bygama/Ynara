import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/PageHeader";
import { UsageView } from "@/features/usage/components/UsageView";

export const metadata: Metadata = { title: "Gasto" };

/**
 * Gasto · "/gasto": cuánta plata gasta Ynara en IA. El encabezado dice qué no está en el
 * número: la voz (no se guarda su costo), los embeddings, las pruebas y las cuentas
 * borradas (su uso se borra con ellas).
 */
export default function GastoPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Gasto"
        lead={
          <>
            Lo que cuesta la IA dentro de la app, en dólares, calculado con el precio de cada
            modelo. <strong>No incluye la voz</strong>, las búsquedas en la memoria, las pruebas ni
            las cuentas borradas.
          </>
        }
      />
      <UsageView />
    </section>
  );
}
