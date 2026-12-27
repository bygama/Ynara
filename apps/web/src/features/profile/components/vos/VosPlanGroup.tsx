"use client";

import {
  type BillingMe,
  canCancel,
  useBillingMe,
  useCancelSubscription,
  useSyncBilling,
} from "@ynara/core/features/billing";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { useToast } from "@/components/kit/ToastStack";
import {
  cancelErrorText,
  formatDay,
  planSubText,
  returnErrorText,
  returnText,
} from "@/features/billing/copy";
import { FEATURES } from "@/lib/features";
import { useUserStore } from "@/stores/user";
import { PremiumSheet } from "./PremiumSheet";
import { PremiumName, VosGroup, VosRow } from "./parts";
import { VosUsage } from "./VosUsage";

/** El ancla del grupo (`/tu#plan`). */
export const PLAN_ANCHOR = "plan";

/** `?plan=premium` abre el paywall; `?plan=vuelta` es la vuelta de Mercado Pago. */
type PlanParam = "premium" | "vuelta";

/** Cada cuánto se vuelve a preguntar por un pago sin confirmar, y hasta cuándo. */
const PENDING_POLL_MS = 20_000;
const PENDING_POLL_FOR_MS = 5 * 60_000;

/**
 * Lee `?plan=` una sola vez, al entrar, y limpia la dirección (Mercado Pago suma sus
 * propios parámetros a la vuelta: se van todos). Con `window.location` y no
 * `useSearchParams`, que pediría un Suspense en la página.
 */
function usePlanParam(ready: boolean, onParam: (param: PlanParam, fromLimit: boolean) => void) {
  const done = useRef(false);
  const latest = useRef(onParam);
  latest.current = onParam;
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    const params = new URLSearchParams(window.location.search);
    const param = params.get("plan");
    if (param !== "premium" && param !== "vuelta") return;
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.hash}`);
    latest.current(param, params.get("desde") === "tope");
  }, [ready]);
}

/**
 * «Plan» de Vos (ADR-043): el plan, el uso de hoy y una sola acción, «Pasar a Premium»
 * (abre el paywall) o «Darme de baja» (una confirmación y listo, Res. 316/2018). El plan
 * y el uso se ven siempre. Lo que ofrece pagar (el botón, el paywall y `/tu?plan=`, la
 * vuelta del pago incluida) va con `FEATURES.paidPlan`. La baja no: una suscripción que
 * puede cobrar (autorizada o pausada) siempre se puede dar de baja, aunque el plan ya sea
 * el gratuito o el plan pago esté apagado.
 */
export function VosPlanGroup({ accountEmail }: { accountEmail: string | undefined }) {
  const router = useRouter();
  const toast = useToast();
  const token = useUserStore((s) => s.token);
  // Después de volver del pago, mientras Mercado Pago no confirma, se vuelve a preguntar.
  const [pollUntil, setPollUntil] = useState<number | null>(null);
  const me = useBillingMe({
    enabled: Boolean(token),
    refetchInterval: (current) =>
      pollUntil !== null &&
      Date.now() < pollUntil &&
      current?.plan === "free" &&
      current.subscription?.status === "pending"
        ? PENDING_POLL_MS
        : false,
  });
  const sync = useSyncBilling();
  const cancel = useCancelSubscription();
  const [wantsPaywall, setWantsPaywall] = useState(false);
  // Se llegó por el enlace del tope: al cerrar la hoja, se vuelve a donde estaba.
  const fromLink = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const planRow = useRef<HTMLDivElement>(null);
  const data = me.data;

  // Al entrar a Vos el uso se vuelve a pedir, aunque lo guardado tenga menos de un minuto
  // (se viene de chatear). Si ya hay un pedido en curso, es ese.
  const { refetch } = me;
  useEffect(() => {
    if (token) void refetch({ cancelRefetch: false });
  }, [token, refetch]);

  // La fila cambia sola (la vuelta del pago, la consulta cada 20 s): se anuncia. Lo que
  // cambia por un toque lo dice el foco.
  const [announce, setAnnounce] = useState(false);

  // La consulta encontró el pago confirmado: el mismo aviso de la vuelta.
  const plan = me.data?.plan;
  useEffect(() => {
    if (pollUntil === null || plan !== "premium") return;
    setPollUntil(null);
    toast("Listo, ya tenés Premium.");
  }, [pollUntil, plan, toast]);

  usePlanParam(FEATURES.paidPlan && Boolean(token), (param, fromLimit) => {
    if (param === "premium") {
      // Solo el enlace del tope vuelve atrás al cerrar: desde afuera, la persona queda en Vos.
      fromLink.current = fromLimit;
      setWantsPaywall(true);
      return;
    }
    setAnnounce(true);
    sync.mutate(undefined, {
      onSuccess: (next) => {
        const text = returnText(next);
        if (text) toast(text);
        else setPollUntil(Date.now() + PENDING_POLL_FOR_MS);
      },
      onError: (error) => toast(returnErrorText(error), { variant: "error" }),
    });
  });

  function closePaywall() {
    setWantsPaywall(false);
    if (fromLink.current) {
      fromLink.current = false;
      router.back();
    }
  }

  function cancelNow() {
    cancel.mutate(undefined, {
      // La fila ya dice la baja y hasta cuándo sigue Premium: el foco va ahí (el botón
      // se fue) y la bajada se anuncia.
      onSuccess: () => planRow.current?.focus(),
      onError: (error) => toast(cancelErrorText(error), { variant: "error" }),
    });
  }

  // Con Premium, el paywall no tiene nada que ofrecer.
  const paywallOpen = wantsPaywall && data?.plan === "free";

  return (
    <>
      <VosGroup title="Plan" anchor={PLAN_ANCHOR}>
        {data ? (
          <>
            <VosRow
              rowRef={planRow}
              liveSub={announce}
              title={data.plan === "premium" ? <PremiumName /> : "Gratuito"}
              sub={sync.isPending ? "Revisando el pago…" : planSubText(data)}
              control={() =>
                sync.isPending ? null : canCancel(data) ? (
                  <button
                    type="button"
                    className="y-btn y-btn-ghost y-btn-sm"
                    aria-haspopup="dialog"
                    aria-disabled={cancel.isPending || undefined}
                    onClick={() => {
                      if (!cancel.isPending) setConfirming(true);
                    }}
                  >
                    {cancel.isPending ? "Dando de baja…" : "Darme de baja"}
                  </button>
                ) : FEATURES.paidPlan && data.plan === "free" ? (
                  <button
                    type="button"
                    className="y-btn y-btn-ghost y-btn-sm"
                    aria-haspopup="dialog"
                    onClick={() => setWantsPaywall(true)}
                  >
                    {data.billing_enabled ? "Pasar a Premium" : "Ver Premium"}
                  </button>
                ) : null
              }
            />
            <VosUsage me={data} />
          </>
        ) : me.isError ? (
          <VosRow
            title="No pude traer tu plan."
            control={() => (
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm"
                onClick={() => void me.refetch()}
              >
                Reintentar
              </button>
            )}
          />
        ) : (
          <VosRow title="Revisando tu plan…" />
        )}
      </VosGroup>

      {FEATURES.paidPlan && data ? (
        <PremiumSheet
          open={paywallOpen}
          onClose={closePaywall}
          me={data}
          accountEmail={accountEmail}
        />
      ) : null}
      <ConfirmModal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="¿Darte de baja de Premium?"
        text={confirmText(data)}
        confirm="Darme de baja"
        cancel="No, seguir"
        onConfirm={cancelNow}
      />
    </>
  );
}

/** Lo que pasa con la baja, en una línea: no se cobra más y hasta cuándo sigue Premium. */
function confirmText(data: BillingMe | undefined): string {
  if (data?.plan === "premium" && data.premium_until) {
    return `No se te cobra más. Seguís con Premium hasta el ${formatDay(data.premium_until)}.`;
  }
  return "No se te cobra más.";
}
