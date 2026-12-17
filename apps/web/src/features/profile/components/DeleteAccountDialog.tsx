"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ApiError, parseRetryAfter } from "@ynara/core/api";
import { billingErrorCode } from "@ynara/core/features/billing";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { GoogleSignInButton } from "@/components/GoogleSignInButton";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { TextField } from "@/components/ui/TextField";
import {
  type AccountDeleteRequest,
  DELETE_CHALLENGE_REFRESH_MS,
  DELETE_CHALLENGE_TTL_MS,
  type UserOut,
  useDeleteAccount,
  useDeleteChallenge,
  useMe,
} from "@/features/profile/api";
import { formatWait } from "@/features/profile/download";
import { env } from "@/lib/env";
import { forgetKnownAccount } from "@/lib/knownAccount";
import { clearWebSession } from "@/lib/session";
import { ChevronRight, SettingsRow } from "./settings-rows";

type Props = {
  open: boolean;
  onClose: () => void;
};

/** Cómo confirma el borrado la cuenta: lo decide la cuenta, no quien pide (ADR-032 D6). */
export type DeleteMethod = "password" | "google";

/**
 * Una cuenta sin contraseña unida a Google confirma con Google; cualquier otra, con la
 * contraseña (como el backend). `null` mientras no se sabe.
 */
export function deleteMethodFor(me: UserOut | undefined): DeleteMethod | null {
  if (!me) return null;
  return !me.has_password && me.has_google ? "google" : "password";
}

/**
 * Copy del error del borrado. 403: la contraseña no coincide, o Google no confirmó (otra
 * cuenta de Google, un token viejo o el desafío vencido). 503 con Google: no se pudo
 * verificar. 503 con `billing_cancel_failed`, con cualquier método: Mercado Pago no dio
 * de baja una suscripción viva (ADR-043) y no se borró nada. 429: pasó el techo de intentos; el `Retry-After` del backend es la ventana
 * entera del bucket, no lo que falta, por eso el "como mucho" (mismo criterio que el
 * export de la cuenta).
 */
export function deleteAccountErrorMessage(
  error: unknown,
  method: DeleteMethod = "password",
): string {
  if (error instanceof ApiError && error.status === 403) {
    return method === "google"
      ? "No pudimos confirmar con Google. Probá de nuevo con la cuenta de Google con la que entrás."
      : "La contraseña no es correcta.";
  }
  if (
    error instanceof ApiError &&
    error.status === 503 &&
    billingErrorCode(error) === "billing_cancel_failed"
  ) {
    return "No pudimos borrar tu cuenta ahora y no se borró nada. Probá de nuevo en un rato.";
  }
  if (error instanceof ApiError && error.status === 503 && method === "google") {
    return "No pudimos confirmar con Google ahora. Probá de nuevo en un rato.";
  }
  if (error instanceof ApiError && error.status === 429) {
    const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
    return seconds === null
      ? "Hubo varios intentos hace poco. Probá de nuevo en un rato."
      : `Hubo varios intentos hace poco. Probá de nuevo en ${formatWait(seconds)}, como mucho.`;
  }
  return "No se pudo borrar tu cuenta. Intentá de nuevo.";
}

/**
 * Dialog del borrado de la cuenta (`DELETE /v1/users/me`): inmediato, total e
 * irreversible. Explica qué se borra, sugiere bajar los datos antes y pide la
 * confirmación que corresponde a la cuenta: la contraseña actual o, para una cuenta de
 * Google sin contraseña, un ingreso nuevo con Google atado al desafío del backend
 * (ADR-032 D6). Tras el 204 limpia la sesión local SIN volver a llamar al logout (el
 * backend ya revocó la sesión; un logout daría 401) y manda a la pantalla de entrada,
 * como el cierre de sesión.
 *
 * Mientras corre la request no se cierra por ninguna vía (Escape, backdrop, la X del
 * `Sheet` ni «Cancelar»): así el resultado, éxito o error, siempre cae con el dialog
 * abierto y un error nunca queda guardado para la próxima apertura.
 */
export function DeleteAccountDialog({ open, onClose }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const deleteAccount = useDeleteAccount();
  // Tras un borrado exitoso la sesión local se limpia antes de salir de la pantalla: sin
  // `done`, el perfil y el desafío se volverían a pedir sin token.
  const [done, setDone] = useState(false);
  const meQuery = useMe({ enabled: open && !done });
  // El último método conocido: al limpiar la sesión el perfil se va del cache, y el dialog
  // no tiene que cambiar de contenido mientras navega.
  const lastMethod = useRef<DeleteMethod | null>(null);
  const known = deleteMethodFor(meQuery.data);
  if (known) lastMethod.current = known;
  const method = done ? lastMethod.current : known;
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Guard del doble click y del cierre: `isPending` recién cambia en el próximo render.
  const inFlight = useRef(false);
  const resetRef = useRef(deleteAccount.reset);
  resetRef.current = deleteAccount.reset;

  // Toda vía de cierre del `Sheet` pasa por acá. Limpia la contraseña del estado local
  // y resetea la mutation: el observer suelta la mutation y, con el `gcTime: 0` del
  // hook, el `MutationCache` la descarta con sus `variables` (la contraseña o el token).
  function handleClose() {
    if (inFlight.current || deleteAccount.isPending) return;
    setPassword("");
    setError(null);
    resetRef.current();
    onClose();
  }

  const pending = deleteAccount.isPending;

  /** Borra la cuenta. Devuelve si salió bien; `false` también si ya había otro en curso. */
  async function confirm(body: AccountDeleteRequest, via: DeleteMethod): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setError(null);
    try {
      await deleteAccount.mutateAsync(body);
      setPassword("");
      setDone(true);
      clearWebSession(queryClient, { revokeRemote: false });
      // La cuenta ya no existe: la próxima vez la entrada vuelve a ofrecer «Crear cuenta».
      forgetKnownAccount();
      router.push("/onboarding");
      return true;
    } catch (err) {
      setError(deleteAccountErrorMessage(err, via));
      return false;
    } finally {
      // Éxito o error, la mutation no se queda con la contraseña ni el token en sus
      // `variables`.
      resetRef.current();
      inFlight.current = false;
    }
  }

  return (
    <Sheet
      open={open}
      onClose={handleClose}
      title="Borrar mi cuenta"
      description="Esta acción es permanente y no se puede deshacer."
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <p className="text-body text-[var(--color-ink)]">
            Se borra todo: tu cuenta, tu memoria, tus conversaciones, tu agenda, tus tareas y tus
            recordatorios. No hay forma de recuperarlo.
          </p>
          <p className="text-body-sm text-[var(--color-ink-soft)]">
            Si querés guardar una copia, antes bajala con «Descargar todos mis datos».
          </p>
        </div>

        {/* El contenido se monta solo con el dialog abierto: el `Sheet` queda montado
            siempre, y el desafío de Google no tiene que sobrevivir a un cierre. */}
        {!open ? null : method === "password" ? (
          <PasswordConfirm
            password={password}
            onPasswordChange={(value) => {
              setPassword(value);
              setError(null);
            }}
            pending={pending}
            error={error}
            onConfirm={() => void confirm({ password }, "password")}
            onCancel={handleClose}
          />
        ) : method === "google" ? (
          <GoogleConfirm
            done={done}
            pending={pending}
            error={error}
            onConfirm={(credential) => confirm({ google_credential: credential }, "google")}
            onCancel={handleClose}
          />
        ) : meQuery.isError ? (
          // Sin el perfil no se sabe cómo confirma la cuenta: pedir una contraseña dejaría
          // trabada a una cuenta de Google, que no tiene.
          <div className="flex flex-col gap-3">
            <p role="alert" className="text-body-sm text-[var(--color-error)]">
              No pudimos cargar tu cuenta. Probá de nuevo.
            </p>
            <Button variant="ghost" onClick={() => void meQuery.refetch()}>
              Reintentar
            </Button>
          </div>
        ) : (
          <p role="status" className="text-body-sm text-[var(--color-ink-soft)]">
            Cargando…
          </p>
        )}
      </div>
    </Sheet>
  );
}

function PasswordConfirm({
  password,
  onPasswordChange,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  password: string;
  onPasswordChange: (value: string) => void;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const canConfirm = password !== "" && !pending;
  return (
    /* Form: Enter en el campo confirma por submit implícito. Con el botón
       deshabilitado el browser no lo dispara y `onSubmit` vuelve a chequear. */
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (canConfirm) onConfirm();
      }}
    >
      {/* `error` en el TextField: `role="alert"` + `aria-invalid` y `aria-describedby`
          del input apuntando al mensaje. */}
      <TextField
        label="Tu contraseña"
        type="password"
        value={password}
        onChange={(e) => onPasswordChange(e.target.value)}
        autoComplete="current-password"
        disabled={pending}
        error={error ?? undefined}
      />

      <div className="flex flex-col gap-3 sm:flex-row-reverse">
        {/* Sin `aria-label`: el nombre accesible es el texto visible. */}
        <Button
          type="submit"
          variant="primary"
          fullWidth
          disabled={!canConfirm}
          className="bg-[var(--color-error)] text-[var(--color-on-error)] hover:bg-[var(--color-error)] hover:opacity-90 active:bg-[var(--color-error)] disabled:hover:opacity-50"
        >
          {pending ? "Borrando…" : "Borrar mi cuenta"}
        </Button>
        <Button variant="ghost" fullWidth onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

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
 * Se monta solo mientras el dialog está abierto, así que cada apertura pide un desafío
 * nuevo. El desafío vale 5 minutos y cada pedido invalida el anterior: se renueva cuando
 * pasa los 4, solo si la pestaña está a la vista y con foco (con el popup de Google
 * abierto la página pierde el foco, y renovarlo ahí haría fallar el token que está por
 * llegar), y nunca durante el borrado. Uno a punto de vencer no se ofrece, y una
 * credencial que llega con el desafío ya vencido no se manda: el backend la rechazaría y
 * gastaría un intento.
 *
 * Si algún día el botón pasa a FedCM (`use_fedcm_for_button`), el selector de cuentas es
 * del navegador y la página no pierde el foco: revisar esta renovación antes.
 */
function GoogleConfirm({
  done,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  done: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: (credential: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const challenge = useDeleteChallenge({ enabled: Boolean(clientId) && !done });
  const { refetch } = challenge;
  // Desde la credencial hasta el fin del borrado; después de un éxito queda en `true`.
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
      if (
        !isFetching &&
        dataUpdatedAt > 0 &&
        current - dataUpdatedAt >= DELETE_CHALLENGE_REFRESH_MS
      ) {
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

  // Al empezar el borrado el botón queda inerte y el foco se iría al `<body>`: va al aviso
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
    if (dataUpdatedAt > 0 && Date.now() - dataUpdatedAt >= DELETE_CHALLENGE_TTL_MS) {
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
    now - challenge.dataUpdatedAt >= DELETE_CHALLENGE_TTL_MS - CHALLENGE_EXPIRY_MARGIN_MS;

  let body: ReactNode;
  if (!clientId) {
    body = (
      <p role="alert" className="text-body-sm text-[var(--color-error)]">
        Tu cuenta entra con Google, y la confirmación con Google no está disponible ahora. Probá de
        nuevo más tarde.
      </p>
    );
  } else if (challenge.isError && !challenge.isFetching) {
    // Aunque quede un `nonce` de antes: si el último pedido falló, ese ya no sirve.
    body = (
      <div className="flex flex-col gap-3">
        <p role="alert" className="text-body-sm text-[var(--color-error)]">
          No pudimos preparar la confirmación con Google. Probá de nuevo en un rato.
        </p>
        <Button variant="ghost" onClick={() => void refetch()}>
          Reintentar
        </Button>
      </div>
    );
  } else if (!nonce || challenge.isFetching || expired) {
    body = (
      <p className="text-body-sm text-[var(--color-ink-soft)]">
        Preparando la confirmación con Google…
      </p>
    );
  } else {
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-body text-[var(--color-ink)]">
          Para confirmar, elegí la cuenta de Google con la que entrás. Apenas la elijas, se borra
          todo.
        </p>
        {/* Mientras corre el borrado el botón queda inerte: sin clics ni foco. */}
        <div inert={pending} className={pending ? "opacity-50" : undefined}>
          <GoogleSignInButton
            clientId={clientId}
            nonce={nonce}
            context="use"
            onCredential={(credential) => void handleCredential(credential)}
            unavailableMessage="No pudimos cargar la confirmación con Google. Revisá tu conexión y volvé a abrir este paso."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {body}
      {error || expiredNotice ? (
        <p
          ref={errorRef}
          tabIndex={-1}
          role="alert"
          className="text-body-sm text-[var(--color-error)]"
        >
          {expiredNotice ? "La confirmación con Google venció. Elegí tu cuenta de nuevo." : error}
        </p>
      ) : null}
      {/* Región viva montada desde el principio: los lectores anuncian el cambio de texto. */}
      <p
        ref={statusRef}
        tabIndex={-1}
        role="status"
        className="text-body-sm text-[var(--color-ink-soft)]"
      >
        {pending ? "Borrando…" : ""}
      </p>
      <Button variant="ghost" fullWidth onClick={onCancel} disabled={pending}>
        Cancelar
      </Button>
    </div>
  );
}

/**
 * Fila «Borrar mi cuenta» de la pestaña Vos, con su dialog. Lleva su propio estado de
 * apertura para que `TuView` no pase las 500 líneas (AI-GUIDELINES #3). El `<dialog>`
 * del `Sheet` es modal (top layer): montarlo dentro del grupo de filas no lo encierra.
 */
export function DeleteAccountRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title="Borrar mi cuenta"
        sub="Se borra todo y no se puede deshacer"
        as="button"
        onClick={() => setOpen(true)}
        action={<ChevronRight />}
      />
      <DeleteAccountDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
