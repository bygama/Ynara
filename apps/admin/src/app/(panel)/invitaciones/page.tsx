import type { Metadata } from "next";
import { InvitesScreen } from "@/features/invites/components/InvitesScreen";

export const metadata: Metadata = { title: "Invitaciones" };

/**
 * Invitaciones · ruta "/invitaciones" (beta cerrada).
 *
 * Server component con el header editorial; el alta, el listado con su uso y la baja
 * viven en `<InvitesScreen/>` (client), que consume `/v1/admin/invite-codes`.
 */
export default function InvitacionesPage() {
  return (
    <section className="flex flex-col gap-8">
      <header className="anim-fade-in flex flex-col gap-2">
        <p className="text-caption text-[var(--color-ink-soft)]">Producto</p>
        <h1 className="text-display text-[var(--color-ink-deep)]">Invitaciones</h1>
        <p className="max-w-[var(--measure-prose)] text-body text-[var(--color-ink-soft)]">
          Códigos de la beta cerrada: cada uno habilita una cantidad de cuentas. El registro
          descuenta un uso por cuenta creada; dar de baja un código no afecta a quienes ya entraron
          con él.
        </p>
      </header>

      <InvitesScreen />
    </section>
  );
}
