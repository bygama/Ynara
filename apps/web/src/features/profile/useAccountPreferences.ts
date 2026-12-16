"use client";

import type { PreferencesPatch, UserPreferences } from "@ynara/shared-schemas";
import { useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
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
 *    memoria y los avisos por tipo, con lo elegido acá encima de lo que trajo `me`.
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

  const value: AccountPrefs = {
    hands_free: pending.hands_free ?? server?.hands_free ?? ACCOUNT_PREF_DEFAULTS.hands_free,
    speak_replies:
      pending.speak_replies ?? server?.speak_replies ?? ACCOUNT_PREF_DEFAULTS.speak_replies,
    voice_speed: pending.voice_speed ?? server?.voice_speed ?? ACCOUNT_PREF_DEFAULTS.voice_speed,
    memory_paused:
      pending.memory_paused ?? server?.memory_paused ?? ACCOUNT_PREF_DEFAULTS.memory_paused,
    notify_reminders:
      pending.notify_reminders ??
      server?.notify_reminders ??
      ACCOUNT_PREF_DEFAULTS.notify_reminders,
    notify_events:
      pending.notify_events ?? server?.notify_events ?? ACCOUNT_PREF_DEFAULTS.notify_events,
    notify_daily:
      pending.notify_daily ?? server?.notify_daily ?? ACCOUNT_PREF_DEFAULTS.notify_daily,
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
      .catch(() => {
        settle(key, next);
        toast(SAVE_ERROR, { variant: "error" });
      });
  }

  function save(patch: PreferencesPatch, local: { isCurrent: () => boolean; revert: () => void }) {
    update.mutateAsync(patch).catch(() => {
      if (local.isCurrent()) local.revert();
      toast(SAVE_ERROR, { variant: "error" });
    });
  }

  return { value, set, save };
}
