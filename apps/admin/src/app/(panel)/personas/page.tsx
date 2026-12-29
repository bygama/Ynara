import type { Metadata } from "next";
import { PEOPLE_TABS } from "@/components/shell/nav-items";
import { PageHeader } from "@/components/shell/PageHeader";
import { UsersView } from "@/features/users/components/UsersView";

export const metadata: Metadata = { title: "Personas" };

/** Personas · "/personas": quiénes usan Ynara, cuánto y cuándo. */
export default function PersonasPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Personas"
        lead="Quiénes tienen cuenta y cuánto la usan. El mail se ve tapado y acá nunca aparece de qué hablan."
        tabs={PEOPLE_TABS}
        range
      />
      <UsersView />
    </section>
  );
}
