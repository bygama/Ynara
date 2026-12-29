"use client";

import { useGoogleCalendarStatus } from "@ynara/core/features/integrations";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import { useOnboardingStore } from "../store";

/**
 * ¿Se ofrece el paso «Traé tu calendario»? Solo con `NEXT_PUBLIC_GOOGLE_CLIENT_ID` y con
 * `available` del backend (ADR-041 D7). Mientras el estado no llegó cuenta como ofrecido
 * (el contador de pasos no salta en producción); si el pedido falla, no se ofrece y el
 * onboarding sigue sin él. Con el diseño nuevo no es un paso: se conecta desde Hoy o Vos.
 */
export function useCalendarOffered(): { offered: boolean; known: boolean } {
  const clientId = FEATURES.newDesign ? undefined : env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const token = useOnboardingStore((s) => s.authedToken);
  const status = useGoogleCalendarStatus({ token, enabled: Boolean(clientId && token) });
  if (!clientId) return { offered: false, known: true };
  if (!token) return { offered: true, known: false };
  if (status.isError) return { offered: false, known: true };
  if (status.data) return { offered: status.data.available, known: true };
  return { offered: true, known: false };
}
