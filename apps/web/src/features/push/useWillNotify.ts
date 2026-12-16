"use client";

import { useMe } from "@/features/profile/api";
import { useUserStore } from "@/stores/user";
import { usePush } from "./usePush";

type NotifyKey = "notify_reminders" | "notify_events" | "notify_daily";

/**
 * Si un aviso de ese tipo de verdad va a llegar a este dispositivo: la suscripción
 * está activa acá y el tipo está prendido en la cuenta. Sin saberlo todavía, `false`:
 * en la duda, la interfaz no promete.
 */
export function useWillNotify(kind: NotifyKey): boolean {
  const token = useUserStore((s) => s.token);
  const me = useMe({ enabled: Boolean(token) });
  const { state } = usePush();
  if (state !== "on" || !me.data) return false;
  return me.data.preferences[kind] ?? true;
}
