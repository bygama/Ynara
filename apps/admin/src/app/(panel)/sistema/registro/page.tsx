import type { Metadata } from "next";
import { SYSTEM_TABS } from "@/components/shell/nav-items";
import { PageHeader } from "@/components/shell/PageHeader";
import { AuditScreen } from "@/features/audit/components/AuditScreen";

export const metadata: Metadata = { title: "Registro" };

/**
 * Registro · "/sistema/registro": cada vez que Ynara leyó o cambió un recuerdo. El
 * schema del hook descarta `record_hash` y `target_id`: no llegan a la pantalla aunque
 * el backend los mande.
 */
export default function RegistroPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Registro"
        lead="Cada vez que Ynara leyó o cambió un recuerdo. Sin decir de quién ni qué decía."
        tabs={SYSTEM_TABS}
        range
      />
      <AuditScreen />
    </section>
  );
}
