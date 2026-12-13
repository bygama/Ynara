"use client";

import {
  googleCalendarErrorMessage,
  isNoRefreshTokenError,
  useConnectGoogleCalendar,
} from "@ynara/core/features/integrations";
import type { GoogleCalendarState } from "@ynara/shared-schemas";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  GOOGLE_CALENDAR_SCOPE,
  type GoogleCodeClient,
  type GoogleCodeClientConfiguration,
  loadGoogleOAuth2,
} from "@/lib/googleIdentity";

/**
 * Del clic a la conexión de Google Calendar (ADR-041 D1):
 * popup de Google (cliente de código, un solo permiso) -> código -> backend.
 *
 * - El cliente se arma al montar: el popup se abre con `requestCode()` sincrónico dentro del
 *   clic, o el navegador lo bloquea.
 * - Si el backend dice `no_refresh_token` (ya había autorizado antes), NO se reabre el popup solo
 *   (saldría fuera del gesto y el navegador lo bloquea): queda `phase = "retry"` con un aviso y
 *   el próximo toque lo vuelve a pedir. El backend revoca ese permiso, así que Google muestra
 *   la pantalla de consentimiento de nuevo.
 * - Cerrar el popup o rechazar el permiso no es un error: vuelve a `idle` sin avisos.
 */

export type ConnectPhase = "idle" | "popup" | "saving" | "retry" | "done";

/** Mail de la cuenta de Google con la que entró la persona (se le sugiere en el popup). */
let loginHintMemory: string | null = null;
export function rememberGoogleLoginHint(email: string | null): void {
  loginHintMemory = email;
}

type Options = {
  clientId: string;
  /** Token explícito del onboarding (el user store todavía no lo tiene). */
  token?: string | null;
  /** Mail para `login_hint`; si no se pasa, vale el recordado al entrar con Google. */
  loginHint?: string | null;
  onConnected?: (state: GoogleCalendarState) => void;
};

export const RETRY_CONNECT_COPY = "Tocá de nuevo para terminar de conectar.";

const BLOCKED_COPY =
  "El navegador bloqueó la ventana de Google. Permitila y tocá el botón de nuevo.";

export function useGoogleCalendarConnect({ clientId, token, loginHint, onConnected }: Options) {
  const mutation = useConnectGoogleCalendar({ token });
  const [phase, setPhase] = useState<ConnectPhase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const client = useRef<GoogleCodeClient | null>(null);
  const onConnectedRef = useRef(onConnected);
  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);
  const mutateRef = useRef(mutation.mutateAsync);
  mutateRef.current = mutation.mutateAsync;
  const hint = loginHint ?? loginHintMemory;

  useEffect(() => {
    let cancelled = false;
    loadGoogleOAuth2().then(
      (oauth2) => {
        if (cancelled) return;
        const config: GoogleCodeClientConfiguration = {
          client_id: clientId,
          scope: GOOGLE_CALENDAR_SCOPE,
          ux_mode: "popup",
          ...(hint ? { login_hint: hint } : {}),
          callback: async (response) => {
            // Rechazar el permiso o cerrar el popup es una decisión, no una falla.
            if (response.error || !response.code) {
              setPhase("idle");
              return;
            }
            setPhase("saving");
            setMessage(null);
            try {
              const state = await mutateRef.current(response.code);
              setPhase("done");
              onConnectedRef.current?.(state);
            } catch (error) {
              if (isNoRefreshTokenError(error)) {
                // Reabrir el popup acá sería fuera del gesto: el navegador lo bloquea.
                setPhase("retry");
                setMessage(RETRY_CONNECT_COPY);
                return;
              }
              setPhase("idle");
              setMessage(googleCalendarErrorMessage(error));
            }
          },
          error_callback: (error) => {
            if (error.type === "popup_failed_to_open") {
              setPhase("idle");
              setMessage(BLOCKED_COPY);
              return;
            }
            if (error.type === "popup_closed") {
              setPhase("idle");
              return;
            }
            setPhase("idle");
            setMessage("No pudimos abrir Google. Probá de nuevo.");
          },
        };
        client.current = oauth2.initCodeClient(config);
        setReady(true);
      },
      () => {
        if (!cancelled)
          setMessage("No pudimos cargar Google. Revisá tu conexión y probá de nuevo.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [clientId, hint]);

  /** Va dentro del clic: abre el popup en el mismo gesto. */
  const connect = useCallback(() => {
    if (!client.current) return;
    setMessage(null);
    setPhase("popup");
    client.current.requestCode();
  }, []);

  return {
    connect,
    phase,
    message,
    ready,
    busy: phase === "popup" || phase === "saving",
    saving: phase === "saving",
  };
}
