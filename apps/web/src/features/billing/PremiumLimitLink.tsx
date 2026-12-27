"use client";

import { useBillingMe } from "@ynara/core/features/billing";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { useUserStore } from "@/stores/user";
import { PREMIUM_HREF } from "./copy";

/**
 * El enlace a Premium se ofrece solo con el plan pago prendido y en el diseño nuevo
 * (el paywall vive en Vos del diseño nuevo). Apagado, el tope no pide `/v1/billing/me`.
 */
export const PREMIUM_UPSELL = FEATURES.paidPlan && FEATURES.newDesign;

type Props = {
  className?: string;
  /** Antes de navegar (la voz se cierra). */
  onNavigate?: () => void;
};

/**
 * «Pasar a Premium», al lado del mensaje del tope de hoy (chat o voz), solo si el plan
 * es el gratuito. Montarlo solo con `PREMIUM_UPSELL`.
 */
export function PremiumLimitLink({ className, onNavigate }: Props) {
  const token = useUserStore((s) => s.token);
  const me = useBillingMe({ enabled: Boolean(token) });
  // Mientras llega el plan, el lugar queda guardado: el turno no salta cuando aparece.
  if (me.data === undefined && me.isPending) {
    return (
      <span className={cn(className, "invisible")} aria-hidden>
        Pasar a Premium
      </span>
    );
  }
  if (me.data?.plan !== "free") return null;
  return (
    <Link href={PREMIUM_HREF} className={className} onClick={onNavigate}>
      Pasar a Premium
    </Link>
  );
}
