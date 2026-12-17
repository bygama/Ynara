"use client";

import { type UseQueryResult, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type BillingMe,
  BillingMeSchema,
  type CheckoutIn,
  CheckoutInSchema,
  type CheckoutOut,
  CheckoutOutSchema,
  type Plan,
} from "@ynara/shared-schemas";
import { ApiError, api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Planes y suscripciones (ADR-043): solo HTTP, compartido web + mobile. El cobro va
 * por Mercado Pago; acá viaja el estado, nunca datos de pago.
 */

/** `GET /v1/billing/me`: el plan, la suscripción y el uso de hoy. */
export async function fetchBillingMe(): Promise<BillingMe> {
  return BillingMeSchema.parse(await api.get<unknown>("/v1/billing/me"));
}

/**
 * El plan de la cuenta. Solo se pide con `enabled` (el plan pago prendido). Con
 * `refetchInterval` (en ms, o una función del plan de ahora) se vuelve a pedir solo,
 * por ejemplo mientras Mercado Pago no confirma un pago.
 */
export function useBillingMe(
  options: {
    enabled?: boolean;
    refetchInterval?: number | false | ((me: BillingMe | undefined) => number | false);
  } = {},
): UseQueryResult<BillingMe> {
  const { refetchInterval } = options;
  return useQuery({
    queryKey: qk.billing.me(),
    queryFn: fetchBillingMe,
    staleTime: 60 * 1000,
    enabled: options.enabled ?? true,
    refetchInterval:
      typeof refetchInterval === "function"
        ? (query) => refetchInterval(query.state.data)
        : (refetchInterval ?? false),
  });
}

/**
 * `POST /v1/billing/checkout` (`201`): crea (o reusa) la suscripción pendiente y
 * devuelve adónde ir a pagar. Valida antes de mandar: un mail mal escrito no sale.
 */
export async function startCheckout(input: CheckoutIn = {}): Promise<CheckoutOut> {
  const body = CheckoutInSchema.parse(input);
  return CheckoutOutSchema.parse(await api.post<unknown>("/v1/billing/checkout", body));
}

export function useCheckout() {
  return useMutation({ mutationFn: startCheckout });
}

/** `POST /v1/billing/sync`: vuelve a preguntarle a Mercado Pago (al volver del pago). */
export async function syncBilling(): Promise<BillingMe> {
  return BillingMeSchema.parse(await api.post<unknown>("/v1/billing/sync"));
}

export function useSyncBilling() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: syncBilling,
    onSuccess: (me) => queryClient.setQueryData(qk.billing.me(), me),
  });
}

/** `POST /v1/billing/cancel` (`204`): la baja, en un paso. El período pagado sigue. */
export async function cancelSubscription(): Promise<void> {
  await api.post<unknown>("/v1/billing/cancel");
}

export function useCancelSubscription() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: cancelSubscription,
    // La baja se ve en el acto; después se confirma con lo que diga el servidor.
    onSuccess: () =>
      queryClient.setQueryData<BillingMe>(qk.billing.me(), (me) =>
        me?.subscription
          ? { ...me, subscription: { ...me.subscription, status: "cancelled", cancelled: true } }
          : me,
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: qk.billing.me() }),
  });
}

/**
 * El `code` de un error de billing (`detail: {code, message}`), o `null`. El 429 del
 * rate limit trae un `detail` de texto: no es un código.
 */
export function billingErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body;
  if (!body || typeof body !== "object") return null;
  const detail = (body as { detail?: unknown }).detail;
  if (detail && typeof detail === "object" && "code" in detail) {
    const code = (detail as { code: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

/** ¿Hay una suscripción que se puede dar de baja? (`authorized` o `paused`, sin baja). */
export function canCancel(me: Pick<BillingMe, "subscription">): boolean {
  const sub = me.subscription;
  return sub !== null && !sub.cancelled && (sub.status === "authorized" || sub.status === "paused");
}

export type { BillingMe, CheckoutIn, CheckoutOut, Plan };
