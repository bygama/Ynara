"use client";

import type { BillingMe } from "@ynara/core/features/billing";
import { useId } from "react";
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
      <Meter label="Chat" percent={me.usage.chat_percent} />
      <Meter label="Voz" percent={me.usage.voice_percent} />
      <p className="y-note">{USAGE_RENEWAL_TEXT}</p>
    </div>
  );
}

/** Rótulo, valor y una barra fina; debajo, el aviso si queda poco o se llegó al tope. */
function Meter({ label, percent }: { label: string; percent: number }) {
  const id = useId();
  const value = usageText(percent);
  const notice = usageNotice(percent);
  return (
    <div className="y-vos-meter">
      <div className="y-vos-meter-head">
        <span id={id}>{label}</span>
        <span className="y-tnum">{value}</span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: la barra de <meter> no toma los mismos estilos en todos los navegadores. */}
      <div
        // react-doctor-disable-next-line react-doctor/prefer-tag-over-role
        role="meter"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={notice ? `${value}. ${notice}` : value}
        className="y-vos-meter-bar"
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      {notice ? <p className="y-vos-meter-notice">{notice}</p> : null}
    </div>
  );
}
