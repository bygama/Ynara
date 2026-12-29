"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
import { useMe } from "@/features/profile/api";
import { PUSH_DENIED_TEXT, PUSH_DISMISSED_TEXT } from "@/features/push/copy";
import type { PushState } from "@/features/push/state";
import { usePush } from "@/features/push/usePush";
import { useUserStore } from "@/stores/user";

/** Por qué este dispositivo no va a avisar; `null` si avisa o si todavía no se sabe. */
export function noPushReason(state: PushState, remindersOn: boolean | undefined): string | null {
  switch (state) {
    case "off":
      return "Este dispositivo no te va a avisar: los avisos están apagados.";
    case "denied":
      return `Este dispositivo no te va a avisar. ${PUSH_DENIED_TEXT}`;
    case "unsupported":
      return "Este navegador no puede mostrar avisos: el recordatorio queda en tu agenda.";
    case "ios-install":
      return "Para que te avise acá, agregá Ynara a la pantalla de inicio.";
    case "unavailable":
      return "Los avisos no están disponibles todavía: el recordatorio queda en tu agenda.";
    case "on":
      return remindersOn === false ? "Tenés apagados los avisos de recordatorios." : null;
    default:
      return null;
  }
}

/**
 * Debajo de un recordatorio recién guardado: si este dispositivo no lo va a
 * avisar, por qué y cómo prenderlo. «Prender avisos» pide el permiso en el mismo
 * toque.
 */
export function ReminderPushNote({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const toast = useToast();
  const token = useUserStore((s) => s.token);
  const me = useMe({ enabled: Boolean(token) });
  const push = usePush();
  const said = useRef<HTMLParagraphElement>(null);
  const [turnedOn, setTurnedOn] = useState(false);
  const reason = noPushReason(push.state, me.data?.preferences?.notify_reminders);
  const text = reason ?? (turnedOn ? "Listo, te aviso a la hora." : null);
  if (text === null) return null;

  const turnOn = async () => {
    const result = await push.toggle(true);
    if (result === "on" || result === "denied") {
      // El botón se va: el foco queda en la frase, que dice cómo quedó.
      setTurnedOn(result === "on");
      said.current?.focus();
    } else if (result === "dismissed") toast(PUSH_DISMISSED_TEXT);
    else if (result === "error")
      toast("No pude prender los avisos. Probá de nuevo.", { variant: "error" });
  };

  return (
    <li className="y-chat-push">
      <p ref={said} tabIndex={-1} className="y-note">
        {text}
      </p>
      {push.state === "off" ? (
        <button
          type="button"
          className="y-btn y-btn-ghost y-btn-sm"
          aria-disabled={push.pending !== null || undefined}
          onClick={() => void turnOn()}
        >
          Prender avisos
        </button>
      ) : push.state === "on" && reason !== null ? (
        <Link href="/tu" className="y-btn y-btn-ghost y-btn-sm" onClick={onNavigate}>
          Abrir Vos
        </Link>
      ) : null}
    </li>
  );
}
