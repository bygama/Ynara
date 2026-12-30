"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { qk } from "@ynara/core";
import { usePushConfig } from "@ynara/core/features/push";
import { useEffect, useState } from "react";
import { shouldEnableMocks } from "@/lib/env";
import { useUserStore } from "@/stores/user";
import { browserPushDevice, type EnableResult, type PushDevice, swScriptUrl } from "./device";
import { mockPushDevice } from "./mockDevice";
import { hadPushOn, rememberPush } from "./remembered";
import { type PushState, resolvePushState } from "./state";

/** El dispositivo de los avisos: con mocks, el simulado (el SW real no corre con MSW). */
export const pushDevice: PushDevice = shouldEnableMocks ? mockPushDevice : browserPushDevice;

/**
 * Deja la suscripción de este navegador a nombre de la cuenta que está adentro, y la rehace si
 * los tenía prendidos y se perdió con la sesión. `false`: no pudo. Si mientras tanto la cuenta
 * salió, no es una falla: ya no hay a quién avisarle.
 */
export async function syncPush(): Promise<boolean> {
  const { userId } = useUserStore.getState();
  const result = await pushDevice.sync({ resubscribe: hadPushOn(userId) });
  if (useUserStore.getState().userId !== userId) return true;
  if (result === "on") rememberPush(userId, true);
  return result !== "error";
}

const RETRY_DELAYS_MS = [2_000, 10_000];

/**
 * Después de cortar todas las sesiones, el backend borró las suscripciones: hay que volver a
 * mandar la de acá, y reintentar, porque Vos los muestra prendidos. `false`: no hubo caso.
 * Si cambia la cuenta corta: de los avisos de la nueva se ocupa su propia carga.
 */
export async function restorePush(): Promise<boolean> {
  const { userId } = useUserStore.getState();
  if (await syncPush()) return true;
  for (const delay of RETRY_DELAYS_MS) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (useUserStore.getState().userId !== userId) return true;
    if (await syncPush()) return true;
  }
  return false;
}

/**
 * Registra el service worker de los avisos. Solo en el navegador y nunca con mocks:
 * MSW usa `mockServiceWorker.js` en el mismo alcance y se pisarían.
 */
export function useRegisterPushWorker(signedIn: boolean): void {
  useEffect(() => {
    if (shouldEnableMocks || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register(swScriptUrl(), { scope: "/" }).catch(() => undefined);
  }, []);
  // Una vez por carga con sesión: si este navegador ya está suscripto, el servidor lo sabe
  // y a nombre de esta cuenta.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!signedIn) return;
    void syncPush().then(() => queryClient.invalidateQueries({ queryKey: qk.push.device() }));
  }, [signedIn, queryClient]);
}

/**
 * El permiso se cambia desde el candado del navegador, sin salir de la pestaña: donde
 * el navegador lo avisa (`permissions.query`), se relee el dispositivo en el acto.
 */
function useWatchPermission(enabled: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled || shouldEnableMocks || !navigator.permissions?.query) return;
    let status: PermissionStatus | null = null;
    const reread = () => void queryClient.invalidateQueries({ queryKey: qk.push.device() });
    navigator.permissions
      .query({ name: "notifications" })
      .then((s) => {
        status = s;
        s.addEventListener("change", reread);
      })
      .catch(() => undefined);
    return () => status?.removeEventListener("change", reread);
  }, [enabled, queryClient]);
}

/** Lo que el navegador dice de este dispositivo. Se relee al volver a la pestaña. */
function useDevice(enabled: boolean) {
  return useQuery({
    queryKey: qk.push.device(),
    queryFn: () => pushDevice.read(),
    staleTime: Number.POSITIVE_INFINITY,
    // El permiso se cambia desde el candado o los ajustes: al volver a la pestaña, se mira
    // de nuevo aunque el dato no haya vencido.
    refetchOnWindowFocus: "always",
    retry: false,
    enabled,
  });
}

/** `busy`: ya hay un pedido en curso y este no se hizo (no es un error). */
export type PushToggleResult = EnableResult | "off" | "error" | "busy";

/**
 * Los avisos en este dispositivo: el estado que se ve (`state`), lo que se está pidiendo
 * (`pending`, el valor al que va el interruptor) y `toggle`, que hay que llamar directo
 * desde el gesto (prender pide el permiso antes de cualquier `await`).
 */
export function usePush({ enabled = true }: { enabled?: boolean } = {}) {
  const queryClient = useQueryClient();
  const device = useDevice(enabled);
  useWatchPermission(enabled);
  const config = usePushConfig({ enabled: enabled && device.data?.support === "supported" });
  const state: PushState = resolvePushState(device, config);
  const [pending, setPending] = useState<boolean | null>(null);

  async function toggle(next: boolean): Promise<PushToggleResult> {
    if (pending !== null) return "busy";
    const key = config.data?.public_key;
    if (next && !key) return "error";
    setPending(next);
    const { userId } = useUserStore.getState();
    try {
      if (next && key) {
        const result = await pushDevice.enable(key);
        if (result === "on" && useUserStore.getState().userId === userId) {
          rememberPush(userId, true);
        }
        return result;
      }
      rememberPush(userId, false);
      await pushDevice.disable();
      return "off";
    } catch {
      return "error";
    } finally {
      await queryClient.invalidateQueries({ queryKey: qk.push.device() });
      setPending(null);
    }
  }

  function retry() {
    if (device.isError) void device.refetch();
    if (config.isError) void config.refetch();
  }

  return { state, permission: device.data?.permission ?? null, pending, toggle, retry };
}
