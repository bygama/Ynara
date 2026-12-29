import type { ReactNode } from "react";
import { AdminShell } from "@/components/shell/AdminShell";
import { AuthGuard } from "@/components/shell/AuthGuard";

/**
 * Layout del grupo `(panel)`: el marco (`AdminShell`) detrás del guard de sesión. El
 * permiso lo decide el backend (401 en `/v1/admin/*`, que `providers.tsx` convierte en
 * volver al login); `AuthGuard` solo cubre que falte la sesión.
 */
export default function PanelLayout({ children }: { children: ReactNode }) {
  return (
    <AuthGuard>
      <AdminShell>{children}</AdminShell>
    </AuthGuard>
  );
}
