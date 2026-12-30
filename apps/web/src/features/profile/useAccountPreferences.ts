"use client";

import type { NotifyLeadMinutes, PreferencesPatch, UserPreferences } from "@ynara/shared-schemas";
import { useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
import { SessionChangedError } from "@/lib/api";
import { useUpdatePreferences } from "./api";

/** Los ajustes de «Vos» que solo viven en la cuenta (no tienen store local). */
export type AccountPrefs = {
  hands_free: boolean;
  speak_replies: boolean;
  voice_speed: number;
  memory_paused: boolean;
  notify_reminders: boolean;
  notify_events: boolean;
  notify_daily: boolean;
  /** Cuántos minutos antes avisa de un evento. */
  notify_events_lead_min: NotifyLeadMinutes;
  /** A qué hora llega el resumen de la mañana, `HH:MM`. */
  notify_daily_time: string;
};

/** Lo que vale para una cuenta que nunca tocó estos ajustes. */
export const ACCOUNT_PREF_DEFAULTS: AccountPrefs = {
  hands_free: false,
  speak_replies: false,
  voice_speed: 1,
  memory_paused: false,
  // Los avisos por tipo arrancan prendidos (default de Pydantic): lo que decide si llegan
  // es el interruptor del dispositivo.
  notify_reminders: true,
  notify_events: true,
  notify_daily: true,
  notify_events_lead_min: 10,
  notify_daily_time: "08:30",
};

export const VOICE_SPEED_MIN = 0.8;
export const VOICE_SPEED_MAX = 1.3;

/** Redondea a centésimos y acota: un 1,3000000004 haría fallar la validación. */
export function clampVoiceSpeed(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Math.min(VOICE_SPEED_MAX, Math.max(VOICE_SPEED_MIN, rounded));
}

const SAVE_ERROR = "No pude guardarlo en tu cuenta. Probá de nuevo.";

/**
 * Los ajustes que viajan con la cuenta (`PATCH /v1/users/me` con `preferences`,
 * que el servidor mergea). Muestra el cambio en el acto y, si el servidor lo
 * rechaza, vuelve atrás y avisa.
 *
 *  - `value`: manos libres, leer respuestas, velocidad de la voz, pausa de la
 *    memoria y los avisos (cuáles, con cuánta anticipación y a qué hora), con lo elegido acá encima de lo que trajo `me`.
 *  - `set`: cambia uno de esos.
 *  - `save`: manda un parche de los que además tienen store local (tema, letra,
 *    contraste, movimiento). Si falla, `revert` deshace el cambio local, pero solo
 *    si `isCurrent()` dice que la pantalla sigue mostrando lo que se mandó (otro
 *    cambio posterior no se pisa).
 */
export function useAccountPreferences(server: UserPreferences | undefined) {
  const update = useUpdatePreferences();
  const toast = useToast();
  // Lo elegido acá que el servidor todavía no confirmó.
  const [pending, setPending] = useState<Partial<AccountPrefs>>({});

  const read = <K extends keyof AccountPrefs>(key: K): AccountPrefs[K] =>
    pending[key] ??
    (server?.[key] as AccountPrefs[K] | null | undefined) ??
    ACCOUNT_PREF_DEFAULTS[key];
  const value: AccountPrefs = {
    hands_free: read("hands_free"),
    speak_replies: read("speak_replies"),
    voice_speed: read("voice_speed"),
    memory_paused: read("memory_paused"),
    notify_reminders: read("notify_reminders"),
    notify_events: read("notify_events"),
    notify_daily: read("notify_daily"),
    notify_events_lead_min: read("notify_events_lead_min"),
    notify_daily_time: read("notify_daily_time"),
  };

  /** Saca `key` de lo pendiente solo si sigue siendo `sent` (otro cambio pudo pisarlo). */
  const settle = <K extends keyof AccountPrefs>(key: K, sent: AccountPrefs[K]) =>
    setPending((prev) => {
      if (prev[key] !== sent) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  function set<K extends keyof AccountPrefs>(key: K, next: AccountPrefs[K]) {
    setPending((prev) => ({ ...prev, [key]: next }));
    // `mutateAsync` y no los callbacks de `mutate`: esos corren solo para la última
    // llamada, y un error de una anterior no volvería atrás.
    update
      .mutateAsync({ [key]: next } as PreferencesPatch)
      .then(() => settle(key, next))
      .catch((error: unknown) => {
        settle(key, next);
        if (error instanceof SessionChangedError) return;
        toast(SAVE_ERROR, { variant: "error" });
      });
  }

  function save(patch: PreferencesPatch, local: { isCurrent: () => boolean; revert: () => void }) {
    update.mutateAsync(patch).catch((error: unknown) => {
      // La cuenta que lo pidió ya no está: lo que se ve es de otra.
      if (error instanceof SessionChangedError) return;
      if (local.isCurrent()) local.revert();
      toast(SAVE_ERROR, { variant: "error" });
    });
  }

  return { value, set, save };
}
