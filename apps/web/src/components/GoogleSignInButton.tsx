"use client";

import { useEffect, useRef, useState } from "react";
import {
  type GoogleButtonConfiguration,
  type GoogleIdConfiguration,
  loadGoogleIdentity,
} from "@/lib/googleIdentity";

type Props = {
  clientId: string;
  /** Recibe el ID token de cada clic. Cada uno sirve una sola vez en el backend. */
  onCredential: (credential: string) => void;
  text?: GoogleButtonConfiguration["text"];
  context?: GoogleIdConfiguration["context"];
  /** El desafío que el backend espera en el token, para confirmar el borrado (D6). */
  nonce?: string;
  /** Qué decir si el script de Google no carga. Por default, la salida del ingreso. */
  unavailableMessage?: string;
};

const DEFAULT_UNAVAILABLE_MESSAGE =
  "No pudimos cargar el botón de Google. Revisá tu conexión o entrá con tu mail.";

/** Ancho máximo que acepta Google para su botón, en píxeles. */
const MAX_WIDTH = 400;
const FALLBACK_WIDTH = 320;

/**
 * Botón «Continuar con Google» de Google Identity Services (ADR-032 D1).
 *
 * Lo dibuja Google adentro de un iframe propio, así que respeta su marca y su idioma
 * (`es-419`). Solo el botón: sin One Tap ni ingreso automático.
 *
 * `initialize` se vuelve a llamar si cambia la configuración (por ejemplo, el `nonce`):
 * Google usa la última. En StrictMode el efecto corre dos veces; el contenedor se vacía
 * antes de dibujar, así no quedan dos botones.
 */
export function GoogleSignInButton({
  clientId,
  onCredential,
  text = "continue_with",
  context = "signin",
  nonce,
  unavailableMessage = DEFAULT_UNAVAILABLE_MESSAGE,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  // El callback de Google se registra una vez por configuración: el ref le da siempre el
  // `onCredential` del último render sin volver a inicializar.
  const onCredentialRef = useRef(onCredential);
  useEffect(() => {
    onCredentialRef.current = onCredential;
  }, [onCredential]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadGoogleIdentity()
      .then((accountsId) => {
        const parent = containerRef.current;
        if (cancelled || !parent) return;
        accountsId.initialize({
          client_id: clientId,
          // `initialize` es global: si el popup se completa después de desmontar, no se
          // entrega la credencial a una pantalla que ya no está.
          callback: (response) => {
            if (!cancelled) onCredentialRef.current(response.credential);
          },
          context,
          nonce,
          ux_mode: "popup",
          auto_select: false,
        });
        parent.replaceChildren();
        accountsId.renderButton(parent, {
          type: "standard",
          theme: "outline",
          size: "large",
          text,
          shape: "pill",
          logo_alignment: "left",
          locale: "es-419",
          width: Math.min(parent.clientWidth || FALLBACK_WIDTH, MAX_WIDTH),
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, context, nonce, text]);

  if (failed) {
    return (
      <p role="status" className="text-body-sm text-[var(--color-ink-soft)]">
        {unavailableMessage}
      </p>
    );
  }
  return <div ref={containerRef} data-testid="google-sign-in" className="min-h-11 w-full" />;
}
