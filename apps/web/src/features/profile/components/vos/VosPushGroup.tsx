"use client";

import { useSendTestPush } from "@ynara/core/features/push";
import type { NotifyLeadMinutes } from "@ynara/shared-schemas";
import { useRef, useState } from "react";
import { Button } from "@/components/kit/Button";
import { Select, type SelectOption } from "@/components/kit/Select";
import { useToast } from "@/components/kit/ToastStack";
import { Switch } from "@/components/kit/Toggle";
import { IosInstallSheet } from "@/features/install/components/IosInstallSheet";
import { useInstall } from "@/features/install/useInstall";
import type { AccountPrefs } from "@/features/profile/useAccountPreferences";
import { PUSH_DENIED_TEXT, PUSH_DISMISSED_TEXT } from "@/features/push/copy";
import type { PushState } from "@/features/push/state";
import { usePush } from "@/features/push/usePush";
import { ApiError } from "@/lib/api";
import { VosGroup, VosRow } from "./parts";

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
  { key: "notify_events", title: "Eventos", sub: "Antes de que empiecen." },
  {
    key: "notify_daily",
    title: "Resumen de la mañana",
    sub: "Con tu agenda y una sugerencia, a la hora que elijas.",
  },
] as const satisfies readonly { key: NotifyKey; title: string; sub: string }[];

const LEADS: Record<NotifyLeadMinutes, string> = {
  5: "5 minutos antes",
  10: "10 minutos antes",
  15: "15 minutos antes",
  30: "30 minutos antes",
  60: "1 hora antes",
};
const LEAD_OPTIONS = Object.entries(LEADS).map(([value, label]) => ({ value, label }));

/** De 5:00 a 11:55 cada 5 minutos: lo que acepta el backend (`DailyTimeSchema`). */
const DAILY_OPTIONS: readonly SelectOption<string>[] = Array.from({ length: 84 }, (_, i) => {
  const minutes = 5 * 60 + i * 5;
  const hour = Math.floor(minutes / 60);
  const rest = String(minutes % 60).padStart(2, "0");
  return { value: `${String(hour).padStart(2, "0")}:${rest}`, label: `${hour}:${rest}` };
});

/** El backend manda el resumen hasta 90 minutos después de la hora elegida, una vez por día. */
const DAILY_WINDOW_MIN = 90;

const minutesOf = (time: string) => {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return hour * 60 + minute;
};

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
 * suscripción, leídos del `pushManager` real) y, prendido, uno por tipo (de la cuenta),
 * con cuánta anticipación y a qué hora, y la prueba. Cuando el navegador o el servidor no pueden, la fila general dice por
 * qué y nada más. Instalar Ynara va acá: en iPhone los avisos dependen de eso.
 */
export function VosPushGroup({ prefs, ready }: Props) {
  const toast = useToast();
  const push = usePush();
  const test = useSendTestPush();
  const generalRow = useRef<HTMLDivElement>(null);
  const install = useInstall();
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

  function changeDailyTime(value: string) {
    const now = new Date();
    const late = now.getHours() * 60 + now.getMinutes() - minutesOf(value);
    const before =
      now.getHours() * 60 + now.getMinutes() - minutesOf(prefs.value.notify_daily_time);
    prefs.set("notify_daily_time", value);
    const label = DAILY_OPTIONS.find((o) => o.value === value)?.label;
    if (late >= DAILY_WINDOW_MIN) {
      toast(`Desde mañana te llega a las ${label}.`);
    } else if (late >= 0 || before >= 0) {
      // Puede haber salido con la hora anterior, y desde acá no se sabe.
      toast(`Si el de hoy ya te llegó, el próximo es mañana a las ${label}.`);
    }
  }

  /** Lo que se elige de un tipo prendido: cuánto antes o a qué hora. */
  function detail(key: NotifyKey) {
    if (!prefs.value[key]) return null;
    if (key === "notify_events") {
      return (
        <Select
          label="Cuánto antes te aviso"
          className="y-vos-select"
          options={LEAD_OPTIONS}
          value={String(prefs.value.notify_events_lead_min)}
          disabled={!ready}
          onChange={(value) =>
            prefs.set("notify_events_lead_min", Number(value) as NotifyLeadMinutes)
          }
        />
      );
    }
    if (key === "notify_daily") {
      return (
        <Select
          label="A qué hora te llega"
          className="y-vos-select"
          options={DAILY_OPTIONS}
          value={prefs.value.notify_daily_time}
          disabled={!ready}
          onChange={changeDailyTime}
        />
      );
    }
    return null;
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
              <Switch
                checked={on}
                onChange={(next) => void toggle(next)}
                aria-labelledby={label}
                aria-describedby={hint}
                busy={busy}
              />
            ) : push.state === "error" ? (
              <Button size="sm" onClick={push.retry}>
                Reintentar
              </Button>
            ) : null
          }
        />
        {on && (push.state === "on" || push.state === "off")
          ? TYPES.map((type) => (
              <VosRow
                key={type.key}
                title={type.title}
                sub={type.sub}
                after={detail(type.key)}
                control={({ label, hint }) => (
                  <Switch
                    checked={prefs.value[type.key]}
                    onChange={(next) => prefs.set(type.key, next)}
                    aria-labelledby={label}
                    aria-describedby={hint}
                    disabled={!ready}
                    busy={busy}
                  />
                )}
              />
            ))
          : null}
        {/* En iPhone sin instalar ya lo ofrece la fila general, con «Cómo». */}
        {install.mode !== "none" && push.state !== "ios-install" ? (
          <VosRow
            title="Instalar Ynara"
            sub="Queda como una app más, con su propio ícono."
            control={() => (
              <Button size="sm" onClick={install.start}>
                Instalar
              </Button>
            )}
          />
        ) : null}
      </VosGroup>
      {/* Fuera del grupo: dentro, sería la última «fila» y la de arriba llevaría filete. */}
      <IosInstallSheet
        open={iosHelp || install.iosHelpOpen}
        onClose={() => {
          setIosHelp(false);
          install.closeIosHelp();
        }}
      />
    </>
  );
}
