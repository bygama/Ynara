"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { loginPath } from "@/lib/loginReturn";
import { useAdminStore } from "@/stores/admin";

const toLogin = () => loginPath(`${window.location.pathname}${window.location.search}`);

/**
 * Guard de sesión del route group `(panel)`: si no hay token admin, rebota a
 * `/login`. El wire del gate `require_admin` real lo cierra el backend (401 en
 * `/v1/admin/*` → `providers.tsx` resetea el store); este guard solo cubre la
 * ausencia de token (no logueado o sesión reseteada).
 *
 * **SSR-safe**: el token vive en Zustand persist (sessionStorage), que NO existe
 * en el server ni en el primer paint pre-hidratación. Por eso el chequeo corre
 * en un `useEffect` (post-mount) y hasta entonces no se renderiza el panel: se
 * evita el flash de contenido protegido y el mismatch de hidratación. El login recibe la
 * pantalla pedida para volver a ella. El
 * `replace` (no `push`) no deja el panel en el historial del navegador.
 */
export function AuthGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const token = useAdminStore((s) => s.token);
  const expiresAt = useAdminStore((s) => s.expiresAt);
  const [checked, setChecked] = useState(false);

  // `token`/`expiresAt` del hook solo disparan el efecto. Para decidir se lee el
  // store: al hidratar una carga directa o una recarga, el hook devuelve el estado
  // inicial del server (sin token) aunque la sesión ya esté recuperada, y decidir
  // con ese valor rebota al login a quien tiene la sesión abierta.
  // biome-ignore lint/correctness/useExhaustiveDependencies: token y expiresAt re-disparan el chequeo
  useEffect(() => {
    const state = useAdminStore.getState();
    const { token: current, expiresAt: until } = state;
    if (current === null || until === null || Date.now() >= until) {
      if (current !== null) state.reset();
      router.replace(toLogin());
      return;
    }
    setChecked(true);
    const remainingMs = until - Date.now();
    const timer = window.setTimeout(() => {
      useAdminStore.getState().reset();
      router.replace(toLogin());
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [token, expiresAt, router]);

  // Sin token o todavía sin verificar (pre-mount): no pintar el panel.
  if (!checked || token === null) return null;

  return <>{children}</>;
}
