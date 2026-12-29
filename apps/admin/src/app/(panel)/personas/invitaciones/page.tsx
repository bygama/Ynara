import type { Metadata } from "next";
import { PEOPLE_TABS } from "@/components/shell/nav-items";
import { PageHeader } from "@/components/shell/PageHeader";
import { InvitesScreen } from "@/features/invites/components/InvitesScreen";

export const metadata: Metadata = { title: "Invitaciones" };

/** Invitaciones · "/personas/invitaciones": códigos para el registro por invitación. */
export default function InvitacionesPage() {
  return (
    <section className="flex flex-col gap-10">
      <PageHeader
        title="Invitaciones"
        lead="Hoy cualquiera se puede registrar: estos códigos solo se piden si el servidor tiene prendido AUTH_INVITE_REQUIRED. Dar de baja un código no afecta a quien ya entró con él."
        tabs={PEOPLE_TABS}
      />
      <InvitesScreen />
    </section>
  );
}
