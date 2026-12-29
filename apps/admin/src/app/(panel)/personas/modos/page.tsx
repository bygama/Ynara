import type { Metadata } from "next";
import { PEOPLE_TABS } from "@/components/shell/nav-items";
import { PageHeader } from "@/components/shell/PageHeader";
import { ModesView } from "@/features/modes/components/ModesView";

export const metadata: Metadata = { title: "Para qué la usan" };

/**
 * Para qué la usan · "/personas/modos". Cuando Ynara cambia sola de modo abre otra
 * charla: la bajada lo aclara, porque si no los números parecen de más.
 */
export default function ModosPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Para qué la usan"
        lead="Las charlas según el modo. Si Ynara cambia de modo en el medio, cuenta como otra charla: una misma conversación puede sumar en más de uno."
        tabs={PEOPLE_TABS}
        range
      />
      <ModesView />
    </section>
  );
}
