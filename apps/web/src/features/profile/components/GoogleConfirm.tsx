"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { GoogleSignInButton } from "@/components/GoogleSignInButton";
import {
  DELETE_CHALLENGE_REFRESH_MS as CHALLENGE_REFRESH_MS,
  DELETE_CHALLENGE_TTL_MS as CHALLENGE_TTL_MS,
} from "@/features/profile/api";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import { AccountAction, AccountText } from "./accountDialog";

export type GoogleConfirmProps = {
  /** El desafío del backend (`useDeleteChallenge`, `usePasswordChallenge`): los dos duran igual. */
  challenge: {
    data: { nonce: string } | undefined;
    dataUpdatedAt: number;
    isError: boolean;
    isFetching: boolean;
    refetch: () => unknown;
  };
  /** Qué hacer y qué pasa al elegir la cuenta: elegirla ya confirma. */
  prompt: string;
  pendingText: string;
  pending: boolean;
  error: string | null;
  /** Manda la credencial. Devuelve si salió bien. */
  onConfirm: (credential: string) => Promise<boolean>;
  onCancel: () => void;
};

/** Cada cuánto se mira la edad del desafío. */
const CHALLENGE_CHECK_MS = 15_000;
/** Margen antes del vencimiento: un `nonce` así de viejo ya no se ofrece. */
const CHALLENGE_EXPIRY_MARGIN_MS = 30_000;
/** Espera tras volver a la ventana, para que antes llegue la credencial del popup. */
const FOCUS_CHECK_DELAY_MS = 1_000;

/** Si la persona está mirando esta pestaña (con el popup de Google abierto, no). */
function pageHasAttention(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

/**
 * Confirmación con Google (ADR-032 D6): el botón le pide a Google un ID token nuevo con
 * el `nonce` del desafío, y ese token es la confirmación. No hay un segundo botón: elegir
 * la cuenta en Google ya es confirmar.
 *
 * Quien la usa la monta solo mientras el dialog está abierto, así que cada apertura pide
 * un desafío nuevo. El desafío vale 5 minutos y cada pedido invalida el anterior: se
 * renueva cuando pasa los 4, solo si la pestaña está a la vista y con foco (con el popup
 * de Google abierto la página pierde el foco, y renovarlo ahí haría fallar el token que
 * está por llegar), y nunca con el pedido en curso. Uno a punto de vencer no se ofrece, y una
 * credencial que llega con el desafío ya vencido no se manda: el backend la rechazaría y
 * gastaría un intento.
 *
 * Si algún día el botón pasa a FedCM (`use_fedcm_for_button`), el selector de cuentas es
 * del navegador y la página no pierde el foco: revisar esta renovación antes.
 */
export function GoogleConfirm({
  challenge,
  prompt,
  pendingText,
  pending,
  error,
  onConfirm,
  onCancel,
}: GoogleConfirmProps) {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const { refetch } = challenge;
  // Desde la credencial hasta el fin del pedido; después de un éxito queda en `true`.
  const busy = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  const [expiredNotice, setExpiredNotice] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);

  // Lo último del desafío, para el intervalo sin rearmarlo en cada render.
  const latest = useRef(challenge);
  latest.current = challenge;

  useEffect(() => {
    if (!clientId) return;
    function check() {
      if (busy.current || !pageHasAttention()) return;
      const current = Date.now();
      setNow(current);
      const { dataUpdatedAt, isFetching } = latest.current;
      if (!isFetching && dataUpdatedAt > 0 && current - dataUpdatedAt >= CHALLENGE_REFRESH_MS) {
        void refetch();
      }
    }
    const id = window.setInterval(check, CHALLENGE_CHECK_MS);
    // Volver a la pestaña no pasa por el popup de Google: ahí se puede renovar enseguida.
    function onVisibility() {
      if (document.visibilityState === "visible") check();
    }
    // Volver a la ventana sí puede ser el cierre del popup, con la credencial en camino:
    // se espera un momento para que llegue primero (y marque `busy`).
    let focusTimer: number | undefined;
    function onFocus() {
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(check, FOCUS_CHECK_DELAY_MS);
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(focusTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [refetch]);

  // Al empezar el pedido el botón queda inerte y el foco se iría al `<body>`: va al aviso
  // de estado. Si falla, va al error.
  useEffect(() => {
    if (pending) statusRef.current?.focus();
  }, [pending]);
  useEffect(() => {
    if (error || expiredNotice) errorRef.current?.focus();
  }, [error, expiredNotice]);

  async function handleCredential(credential: string) {
    if (busy.current) return;
    const { dataUpdatedAt } = latest.current;
    if (dataUpdatedAt > 0 && Date.now() - dataUpdatedAt >= CHALLENGE_TTL_MS) {
      // El popup quedó abierto más de lo que dura el desafío: ni se intenta.
      setExpiredNotice(true);
      setNow(Date.now());
      void refetch();
      return;
    }
    setExpiredNotice(false);
    busy.current = true;
    if (await onConfirm(credential)) return;
    busy.current = false;
    // El desafío pudo haberse gastado o vencido: el próximo intento sale con uno nuevo.
    void refetch();
  }

  const nonce = challenge.data?.nonce;
  const expired =
    challenge.dataUpdatedAt > 0 &&
    now - challenge.dataUpdatedAt >= CHALLENGE_TTL_MS - CHALLENGE_EXPIRY_MARGIN_MS;

  let body: ReactNode;
  if (!clientId) {
    body = (
      <AccountText tone="error" role="alert">
        Tu cuenta entra con Google, y la confirmación con Google no está disponible ahora. Probá de
        nuevo más tarde.
      </AccountText>
    );
  } else if (challenge.isError && !challenge.isFetching) {
    // Aunque quede un `nonce` de antes: si el último pedido falló, ese ya no sirve.
    body = (
      <>
        <AccountText tone="error" role="alert">
          {FEATURES.newDesign
            ? "No pude preparar la confirmación con Google. Fijate si tenés conexión y probá de nuevo en un rato."
            : "No pudimos preparar la confirmación con Google. Probá de nuevo en un rato."}
        </AccountText>
        <AccountAction onClick={() => void refetch()}>Reintentar</AccountAction>
      </>
    );
  } else if (!nonce || challenge.isFetching || expired) {
    body = <AccountText tone="soft">Preparando la confirmación con Google…</AccountText>;
  } else {
    body = (
      <>
        <AccountText>{prompt}</AccountText>
        {/* Mientras corre el pedido el botón queda inerte: sin clics ni foco. */}
        <div inert={pending} className={pending ? "opacity-50" : undefined}>
          <GoogleSignInButton
            clientId={clientId}
            nonce={nonce}
            context="use"
            onCredential={(credential) => void handleCredential(credential)}
            unavailableMessage={`${FEATURES.newDesign ? "No pude" : "No pudimos"} cargar la confirmación con Google. Revisá tu conexión y volvé a abrir este paso.`}
          />
        </div>
      </>
    );
  }

  return (
    <>
      {body}
      {error || expiredNotice ? (
        <AccountText tone="error" role="alert" ref={errorRef} tabIndex={-1}>
          {expiredNotice ? "La confirmación con Google venció. Elegí tu cuenta de nuevo." : error}
        </AccountText>
      ) : null}
      {/* Región viva montada desde el principio: los lectores anuncian el cambio de texto. */}
      <AccountText tone="soft" role="status" ref={statusRef} tabIndex={-1}>
        {pending ? pendingText : ""}
      </AccountText>
      <AccountAction onClick={onCancel} disabled={pending}>
        Cancelar
      </AccountAction>
    </>
  );
}
