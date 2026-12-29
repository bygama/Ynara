import type { Metadata } from "next";
import { SYSTEM_TABS } from "@/components/shell/nav-items";
import { PageHeader } from "@/components/shell/PageHeader";
import { SystemView } from "@/features/system/components/SystemView";

export const metadata: Metadata = { title: "Sistema" };

/** Sistema · "/sistema": si anda lo que hay atrás. Es una foto de ahora, sin período. */
export default function SistemaPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Sistema"
        lead="Lo que hay atrás de Ynara y si está andando ahora."
        tabs={SYSTEM_TABS}
      />
      <SystemView />
    </section>
  );
}
