"use client";

import { useGoogleCalendarStatus } from "@ynara/core/features/integrations";
import { useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
import {
  RETRY_CONNECT_COPY,
  useGoogleCalendarConnect,
} from "@/features/integrations/useGoogleCalendarConnect";
import { env } from "@/lib/env";

/**
 * Si la Agenda vacía ofrece traer Google Calendar (ADR-041): hay cliente de Google,
 * el backend lo ofrece y la cuenta no lo conectó. El estado es el mismo de Vos
 * (`qk.integrations.googleCalendar()`); si no llega, no se ofrece.
 */
export function useCalendarInvite(): boolean {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const status = useGoogleCalendarStatus({ enabled: Boolean(clientId) });
  return Boolean(clientId && status.data?.available && !status.data.connected);
}

/** «Listo, entró 1 evento.» / «Listo, entraron 12 eventos.» */
export function importedToast(count: number): string {
  if (count === 0) return "Google Calendar conectado.";
  return count === 1 ? "Listo, entró 1 evento." : `Listo, entraron ${count} eventos.`;
}

const NOT_LOADED = "No pude abrir Google. Probá de nuevo en un rato.";
const LOADING = "Un segundo, estoy abriendo Google: tocá de nuevo.";

type Props = {
  /** Conectado: la invitación se va; quien la muestra decide adónde va el foco. */
  onConnected?: () => void;
  /** Lo que cierra la frase después del enlace («.»), antes de un aviso de error. */
  suffix?: string;
};

/**
 * «traé tu Google Calendar», un enlace dentro de la frase del vacío (Día, Semana y
 * Mes): es secundaria, la acción de la Agenda sigue siendo escribir el evento. Usa
 * el mismo flujo que Vos y la bienvenida (`useGoogleCalendarConnect`: el popup se
 * abre dentro del toque). Solo se monta cuando se ofrece, porque al montar carga el
 * script de Google. No se deshabilita mientras carga: si se toca antes, pide un
 * segundo; si la carga falló, lo dice; si nadie lo tocó, no se anuncia nada. La
 * etiqueta no cambia mientras guarda (la frase no se rompe): lo dice `aria-busy`.
 */
export function CalendarInvite({ onConnected, suffix = "" }: Props) {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "";
  const toast = useToast();
  const [tried, setTried] = useState(false);
  const google = useGoogleCalendarConnect({
    clientId,
    onConnected: (next) => {
      toast(importedToast(next.imported_count));
      onConnected?.();
    },
  });
  const label =
    google.phase === "retry" ? "terminá de conectar Google Calendar" : "traé tu Google Calendar";
  // Sin cargar: con el aviso de falla del hook, falló; sin aviso, todavía carga.
  const loadMessage = google.message ? NOT_LOADED : LOADING;
  const message = !tried
    ? null
    : !google.ready
      ? loadMessage
      : google.message === RETRY_CONNECT_COPY
        ? null
        : google.message;
  return (
    <>
      {/* El enlace y el punto que cierra la frase van juntos: el punto no queda solo. */}
      <span className="y-agenda-gcal-wrap">
        <button
          type="button"
          className="y-link-btn y-agenda-gcal"
          aria-busy={google.busy || undefined}
          onClick={() => {
            setTried(true);
            if (google.ready && !google.busy) google.connect();
          }}
        >
          {label}
        </button>
        {suffix}
      </span>
      {message ? (
        <>
          {" "}
          <span role="alert" className="y-field-error y-agenda-gcal-error">
            {message}
          </span>
        </>
      ) : null}
    </>
  );
}
