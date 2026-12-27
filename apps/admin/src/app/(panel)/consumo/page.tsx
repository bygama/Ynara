import type { Metadata } from "next";
import { UsageView } from "@/features/usage/components/UsageView";

export const metadata: Metadata = { title: "Consumo" };

/**
 * Consumo · ruta "/consumo": cuánta plata gasta Ynara en IA.
 *
 * Server component con el header; los datos viven en `<UsageView/>` (client), que
 * consume `/v1/admin/usage`. El header dice qué no está en el número: la voz (sus cuotas
 * viven en Redis y no se guarda un costo), los embeddings, el playground y las cuentas
 * borradas (su uso se borra con ellas).
 */
export default function ConsumoPage() {
  return (
    <section className="flex flex-col gap-8">
      <header className="anim-fade-in flex flex-col gap-2">
        <p className="text-caption text-[var(--color-ink-soft)]">Producto</p>
        <h1 className="text-display text-[var(--color-ink-deep)]">Consumo</h1>
        <p className="max-w-[var(--measure-prose)] text-body text-[var(--color-ink-soft)]">
          Cuánto gasta Ynara en IA, en dólares. Es un gasto estimado con el precio de cada modelo,
          no la factura. <strong>No incluye la voz (ElevenLabs)</strong>: hoy ese costo no se
          guarda. Tampoco los embeddings, el Playground ni las cuentas borradas.
        </p>
      </header>

      <UsageView />
    </section>
  );
}
