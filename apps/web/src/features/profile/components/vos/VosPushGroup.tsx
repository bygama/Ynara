"use client";

import { useSendTestPush } from "@ynara/core/features/push";
import { useRef, useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
import { IosInstallSheet } from "@/features/install/components/IosInstallSheet";
import type { AccountPrefs } from "@/features/profile/useAccountPreferences";
import { PUSH_DENIED_TEXT, PUSH_DISMISSED_TEXT } from "@/features/push/copy";
import type { PushState } from "@/features/push/state";
import { usePush } from "@/features/push/usePush";
import { ApiError } from "@/lib/api";
import { VosGroup, VosRow, VosSwitch } from "./parts";

/** El ancla de la sección, para llegar con un enlace (`/tu#avisos`). */
export const PUSH_ANCHOR = "avisos";

/** La bajada de la fila general: una sola, la del estado de ahora. */
export function pushStatusText(state: PushState): string {
  switch (state) {
    case "loading":
      return "Revisando este dispositivo…";
    case "error":
      return "No pude revisar los avisos de este dispositivo.";
    case "unsupported":
      return "Este navegador no puede mostrar avisos.";
    case "ios-install":
      return "Para recibir avisos, agregá Ynara a la pantalla de inicio.";
    case "unavailable":
      return "Los avisos no están disponibles todavía.";
    case "denied":
      return PUSH_DENIED_TEXT;
    case "off":
      return "Para que te lleguen aunque Ynara esté cerrada.";
    case "on":
      return "Te llegan aunque Ynara esté cerrada.";
  }
}

/** Con el interruptor general a la vista; cargando, quieto, para que la fila no salte. */
export function pushHasSwitch(state: PushState): boolean {
  return state === "on" || state === "off" || state === "loading";
}

type NotifyKey = "notify_reminders" | "notify_events" | "notify_daily";

const TYPES = [
  { key: "notify_reminders", title: "Recordatorios", sub: "A la hora." },
  { key: "notify_events", title: "Eventos", sub: "10 minutos antes." },
  {
    key: "notify_daily",
    title: "Resumen de la mañana",
    sub: "A las 8:30, con tu agenda y una sugerencia.",
  },
] as const satisfies readonly { key: NotifyKey; title: string; sub: string }[];

type Props = {
  prefs: {
    value: AccountPrefs;
    set: <K extends keyof AccountPrefs>(k: K, v: AccountPrefs[K]) => void;
  };
  /** Si ya llegó lo guardado en la cuenta (sin eso, los tipos no se tocan). */
  ready: boolean;
};

/**
 * «Avisos» de Vos: el interruptor de este dispositivo (permiso del navegador y
 * suscripción, leídos del `pushManager` real) y, prendido, uno por tipo (de la cuenta)
 * y la prueba. Cuando el navegador o el servidor no pueden, la fila general dice por
 * qué y nada más.
 */
export function VosPushGroup({ prefs, ready }: Props) {
  const toast = useToast();
  const push = usePush();
  const test = useSendTestPush();
  const generalRow = useRef<HTMLDivElement>(null);
  const [iosHelp, setIosHelp] = useState(false);
  const busy = push.pending !== null || push.state === "loading";
  // Mientras pide, el interruptor ya muestra a dónde va.
  const on = push.pending ?? push.state === "on";
  const shown: PushState =
    push.state === "on" || push.state === "off" ? (on ? "on" : "off") : push.state;

  async function toggle(next: boolean) {
    if (busy) return;
    const result = await push.toggle(next);
    if (result === "denied") {
      // El interruptor se va: el foco queda en la fila, que dice qué pasó.
      generalRow.current?.focus();
    } else if (result === "dismissed") {
      toast(PUSH_DISMISSED_TEXT);
    } else if (result === "error") {
      toast(
        next ? "No pude prender los avisos. Probá de nuevo." : "No pude apagarlos. Probá de nuevo.",
        { variant: "error" },
      );
    }
  }

  async function sendTest() {
    if (test.isPending) return;
    try {
      const { sent } = await test.mutateAsync();
      toast(sent > 0 ? "Te mandé un aviso de prueba." : "No hay ningún dispositivo suscripto.");
    } catch (error) {
      const limited = error instanceof ApiError && error.status === 429;
      toast(limited ? "Esperá un minuto y probá de nuevo." : "No pude mandarlo. Probá de nuevo.", {
        variant: "error",
      });
    }
  }

  return (
    <>
      <VosGroup title="Avisos" anchor={PUSH_ANCHOR}>
        <VosRow
          rowRef={generalRow}
          liveSub
          title="Avisos en este dispositivo"
          sub={pushStatusText(shown)}
          after={
            push.state === "on" && push.pending === null ? (
              <button
                type="button"
                className="y-link-btn y-vos-test"
                aria-disabled={test.isPending || undefined}
                onClick={() => void sendTest()}
              >
                Mandar uno de prueba
              </button>
            ) : push.state === "ios-install" ? (
              <button
                type="button"
                className="y-link-btn y-vos-test"
                aria-haspopup="dialog"
                onClick={() => setIosHelp(true)}
              >
                Cómo
              </button>
            ) : null
          }
          control={({ label, hint }) =>
            pushHasSwitch(push.state) ? (
              <VosSwitch
                checked={on}
                onChange={(next) => void toggle(next)}
                labelledBy={label}
                describedBy={hint}
                busy={busy}
              />
            ) : push.state === "error" ? (
              <button type="button" className="y-btn y-btn-ghost y-btn-sm" onClick={push.retry}>
                Reintentar
              </button>
            ) : null
          }
        />
        {on && (push.state === "on" || push.state === "off")
          ? TYPES.map((type) => (
              <VosRow
                key={type.key}
                title={type.title}
                sub={type.sub}
                control={({ label, hint }) => (
                  <VosSwitch
                    checked={prefs.value[type.key]}
                    onChange={(next) => prefs.set(type.key, next)}
                    labelledBy={label}
                    describedBy={hint}
                    disabled={!ready}
                    busy={busy}
                  />
                )}
              />
            ))
          : null}
      </VosGroup>
      {/* Fuera del grupo: dentro, sería la última «fila» y la de arriba llevaría filete. */}
      {push.state === "ios-install" ? (
        <IosInstallSheet open={iosHelp} onClose={() => setIosHelp(false)} />
      ) : null}
    </>
  );
}
