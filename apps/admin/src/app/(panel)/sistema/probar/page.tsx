import type { Metadata } from "next";
import { SYSTEM_TABS } from "@/components/shell/nav-items";
import { PageHeader } from "@/components/shell/PageHeader";
import { PlaygroundScreen } from "@/features/playground/components/PlaygroundScreen";

export const metadata: Metadata = { title: "Probar la IA" };

/**
 * Probar la IA · "/sistema/probar" (ADR-018/019): mensajes sueltos a un modelo, sin tocar
 * la memoria ni las charlas de nadie. Gasta del mismo saldo que la app.
 */
export default function ProbarPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Probar la IA"
        lead="Escribile directo a un modelo. No toca la memoria ni las charlas de nadie, pero sí gasta saldo."
        tabs={SYSTEM_TABS}
      />
      <PlaygroundScreen />
    </section>
  );
}
