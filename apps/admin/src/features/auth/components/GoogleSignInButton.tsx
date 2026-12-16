"use client";

import { useEffect, useRef, useState } from "react";
import { loadGoogleIdentity } from "@/lib/googleIdentity";

type Props = {
  clientId: string;
  /** Recibe el ID token de cada clic. Cada uno sirve una sola vez en el backend. */
  onCredential: (credential: string) => void;
};

/** Ancho máximo que acepta Google para su botón, en píxeles. */
const MAX_WIDTH = 400;
const FALLBACK_WIDTH = 320;

/**
 * Botón «Entrar con Google» de Google Identity Services (ADR-032 D1). Lo dibuja Google en
 * un iframe propio, en popup y sin One Tap. El contenedor se vacía antes de dibujar: en
 * StrictMode el efecto corre dos veces y no deben quedar dos botones.
 */
export function GoogleSignInButton({ clientId, onCredential }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  // El callback de Google se registra una vez: el ref le da siempre el último `onCredential`.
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
          callback: (response) => {
            if (!cancelled) onCredentialRef.current(response.credential);
          },
          context: "signin",
          ux_mode: "popup",
          auto_select: false,
        });
        parent.replaceChildren();
        accountsId.renderButton(parent, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "signin_with",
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
  }, [clientId]);

  if (failed) {
    return (
      <p role="status" className="text-body-sm text-[var(--color-ink-soft)]">
        No pudimos cargar el botón de Google. Entrá con tu mail.
      </p>
    );
  }
  return <div ref={containerRef} data-testid="google-sign-in" className="min-h-11 w-full" />;
}
