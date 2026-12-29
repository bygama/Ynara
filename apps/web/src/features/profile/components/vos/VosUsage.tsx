"use client";

import type { BillingMe } from "@ynara/core/features/billing";
import { useId } from "react";
import { AnimatedNumber } from "@/components/kit/AnimatedList";
import { Meter } from "@/components/kit/States";
import { USAGE_RENEWAL_TEXT, usageNotice, usageText } from "@/features/billing/copy";

/**
 * «Uso de hoy» de Vos (ADR-043): un medidor para el chat y otro para la voz, y cuándo
 * vuelven a cero. El color es el del plan (azul el gratuito, violeta Premium); que quede
 * poco o que se haya llegado al tope lo dice el texto, no el color.
 */
export function VosUsage({ me }: { me: BillingMe }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: son lecturas, no los campos de un formulario.
    <div
      // react-doctor-disable-next-line react-doctor/prefer-tag-over-role
      role="group"
      aria-labelledby={id}
      className="y-row y-vos-stack y-vos-usage"
      data-plan={me.plan}
    >
      <span id={id} className="y-row-title">
        Uso de hoy
      </span>
      <DayMeter label="Chat" percent={me.usage.chat_percent} />
      <DayMeter label="Voz" percent={me.usage.voice_percent} />
      <p className="y-note">{USAGE_RENEWAL_TEXT}</p>
    </div>
  );
}

/** Lo usado de uno de los topes, con el aviso si queda poco o se llegó. */
function DayMeter({ label, percent }: { label: string; percent: number }) {
  return (
    <Meter
      label={label}
      value={percent}
      max={100}
      valueText={usageText(percent)}
      valueNode={<AnimatedNumber value={percent} format={usageText} />}
      notice={usageNotice(percent)}
    />
  );
}
