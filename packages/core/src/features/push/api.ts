"use client";

import { type UseQueryResult, useMutation, useQuery } from "@tanstack/react-query";
import {
  type PushConfig,
  PushConfigSchema,
  type PushSubscriptionIn,
  PushSubscriptionInSchema,
  type PushTestOut,
  PushTestOutSchema,
} from "@ynara/shared-schemas";
import { api } from "../../api";
import { qk } from "../../query-keys";

/**
 * Avisos por Web Push: solo HTTP, compartido web + mobile. Lo del navegador (el
 * permiso, `pushManager`, el service worker) vive en la web.
 */

const SUBSCRIPTIONS = "/v1/push/subscriptions";

/** `GET /v1/push/config`: la clave pública VAPID, o `null` si el servidor no tiene. */
export async function fetchPushConfig(): Promise<PushConfig> {
  const raw = await api.get<unknown>("/v1/push/config");
  return PushConfigSchema.parse(raw);
}

/** La clave cambia muy de vez en cuando: se pide una vez por sesión de la pantalla. */
export function usePushConfig(options: { enabled?: boolean } = {}): UseQueryResult<PushConfig> {
  return useQuery({
    queryKey: qk.push.config(),
    queryFn: fetchPushConfig,
    staleTime: 10 * 60 * 1000,
    enabled: options.enabled ?? true,
  });
}

/**
 * `POST /v1/push/subscriptions` con el `toJSON()` de la suscripción (upsert por
 * endpoint). Valida antes de mandar: un endpoint que no es https no sale.
 */
export async function savePushSubscription(subscription: unknown): Promise<void> {
  const body: PushSubscriptionIn = PushSubscriptionInSchema.parse(subscription);
  await api.post<unknown>(SUBSCRIPTIONS, body);
}

/**
 * `DELETE /v1/push/subscriptions` (idempotente). `token` sirve al cerrar sesión: con
 * el header explícito, un 401 no dispara el refresco ni la salida forzada.
 */
export async function deletePushSubscription(
  endpoint: string,
  token?: string | null,
): Promise<void> {
  await api.delete<unknown>(SUBSCRIPTIONS, {
    body: { endpoint },
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
  });
}

/** `POST /v1/push/test` (`202`): manda un aviso de prueba a las suscripciones de la cuenta. */
export async function sendTestPush(): Promise<PushTestOut> {
  const raw = await api.post<unknown>("/v1/push/test");
  return PushTestOutSchema.parse(raw);
}

/** «Probar un aviso». El resultado dice a cuántos dispositivos salió. */
export function useSendTestPush() {
  return useMutation({ mutationFn: sendTestPush });
}

export type { PushConfig, PushSubscriptionIn, PushTestOut };
