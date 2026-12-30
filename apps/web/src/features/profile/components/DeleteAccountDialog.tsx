"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ApiError, parseRetryAfter } from "@ynara/core/api";
import { billingErrorCode } from "@ynara/core/features/billing";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { PasswordField } from "@/components/kit/PasswordField";
import { TextField } from "@/components/ui/TextField";
import {
  type AccountDeleteRequest,
  type UserOut,
  useDeleteAccount,
  useDeleteChallenge,
  useMe,
} from "@/features/profile/api";
import { formatWait } from "@/features/profile/download";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import { forgetKnownAccount } from "@/lib/knownAccount";
import { clearWebSession } from "@/lib/session";
import { AccountAction, AccountActions, AccountSheet, AccountText } from "./accountDialog";
import { GoogleConfirm, type GoogleConfirmProps } from "./GoogleConfirm";
import { ChevronRight, SettingsRow } from "./settings-rows";

/** El diseño de siempre queda con sus palabras. */
const DELETE_TITLE = FEATURES.newDesign ? "Borrar tu cuenta" : "Borrar mi cuenta";
const COULD_NOT = FEATURES.newDesign ? "No pude" : "No pudimos";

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
      ? `${COULD_NOT} confirmar con Google. Probá de nuevo con la cuenta de Google con la que entrás.`
      : "La contraseña no es correcta.";
  }
  if (
    error instanceof ApiError &&
    error.status === 503 &&
    billingErrorCode(error) === "billing_cancel_failed"
  ) {
    return `${COULD_NOT} borrar tu cuenta ahora y no se borró nada. Probá de nuevo en un rato.`;
  }
  if (error instanceof ApiError && error.status === 503 && method === "google") {
    return `${COULD_NOT} confirmar con Google ahora. Probá de nuevo en un rato.`;
  }
  if (error instanceof ApiError && error.status === 429) {
    const seconds = parseRetryAfter(error.headers?.get("Retry-After"));
    return seconds === null
      ? "Hubo varios intentos hace poco. Probá de nuevo en un rato."
      : `Hubo varios intentos hace poco. Probá de nuevo en ${formatWait(seconds)}, como mucho.`;
  }
  return FEATURES.newDesign
    ? "No pude borrar tu cuenta. Fijate si tenés conexión y probá de nuevo."
    : "No se pudo borrar tu cuenta. Intentá de nuevo.";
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
    <AccountSheet
      open={open}
      onClose={handleClose}
      title={DELETE_TITLE}
      description="Esta acción es permanente y no se puede deshacer."
    >
      <div className={FEATURES.newDesign ? "y-head" : "flex flex-col gap-2"}>
        <AccountText>
          Se borra todo: tu cuenta, tu memoria, tus{" "}
          {FEATURES.newDesign ? "charlas" : "conversaciones"}, tu agenda, tus tareas y tus
          recordatorios. No hay forma de recuperarlo.
        </AccountText>
        <AccountText tone="soft">
          {FEATURES.newDesign
            ? "Si querés guardar una copia, antes descargá todos tus datos."
            : "Si querés guardar una copia, antes bajala con «Descargar todos mis datos»."}
        </AccountText>
      </div>

      {/* El contenido se monta solo con el dialog abierto: el `Sheet` de siempre queda
            montado, y el desafío de Google no tiene que sobrevivir a un cierre. La hoja del
            kit ya lo desmonta, después de salir. */}
      {!open && !FEATURES.newDesign ? null : method === "password" ? (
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
        <DeleteWithGoogle
          done={done}
          pending={pending}
          error={error}
          onConfirm={(credential) => confirm({ google_credential: credential }, "google")}
          onCancel={handleClose}
        />
      ) : meQuery.isError ? (
        // Sin el perfil no se sabe cómo confirma la cuenta: pedir una contraseña dejaría
        // trabada a una cuenta de Google, que no tiene.
        <>
          <AccountText tone="error" role="alert">
            {FEATURES.newDesign
              ? "No pude cargar tu cuenta. Fijate si tenés conexión y probá de nuevo."
              : "No pudimos cargar tu cuenta. Probá de nuevo."}
          </AccountText>
          <AccountAction onClick={() => void meQuery.refetch()}>Reintentar</AccountAction>
        </>
      ) : (
        <AccountText tone="soft" role="status">
          Cargando…
        </AccountText>
      )}
    </AccountSheet>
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
      className={FEATURES.newDesign ? "y-vos-form" : "flex flex-col gap-5"}
      onSubmit={(event) => {
        event.preventDefault();
        if (canConfirm) onConfirm();
      }}
    >
      {/* `error` en el campo: `role="alert"` + `aria-invalid` y `aria-describedby` del
          input apuntando al mensaje. En los dos, el gestor de contraseñas la completa. */}
      {FEATURES.newDesign ? (
        <PasswordField
          label="Tu contraseña"
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          autoComplete="current-password"
          // Sin `disabled`: el foco se iría del campo y un error no encontraría a nadie.
          readOnly={pending}
          error={error}
        />
      ) : (
        <TextField
          label="Tu contraseña"
          type="password"
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          autoComplete="current-password"
          disabled={pending}
          error={error ?? undefined}
        />
      )}

      <AccountActions>
        {/* Sin `aria-label`: el nombre accesible es el texto visible. */}
        <AccountAction
          type="submit"
          tone="danger"
          disabled={password === ""}
          pending={pending}
          pendingText="Borrando…"
        >
          {DELETE_TITLE}
        </AccountAction>
        <AccountAction onClick={onCancel} disabled={pending}>
          Cancelar
        </AccountAction>
      </AccountActions>
    </form>
  );
}

/** La confirmación con Google del borrado: el desafío es el suyo. */
function DeleteWithGoogle({
  done,
  ...rest
}: Pick<GoogleConfirmProps, "pending" | "error" | "onConfirm" | "onCancel"> & { done: boolean }) {
  const challenge = useDeleteChallenge({
    enabled: Boolean(env.NEXT_PUBLIC_GOOGLE_CLIENT_ID) && !done,
  });
  return (
    <GoogleConfirm
      {...rest}
      challenge={challenge}
      prompt="Para confirmar, elegí la cuenta de Google con la que entrás. Apenas la elijas, se borra todo."
      pendingText="Borrando…"
    />
  );
}

/**
 * Fila «Borrar tu cuenta» de la pestaña Vos, con su dialog. Lleva su propio estado de
 * apertura para que `TuView` no pase las 500 líneas (AI-GUIDELINES #3). El `<dialog>`
 * del `Sheet` es modal (top layer): montarlo dentro del grupo de filas no lo encierra.
 */
export function DeleteAccountRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title={DELETE_TITLE}
        sub="Se borra todo y no se puede deshacer"
        as="button"
        onClick={() => setOpen(true)}
        action={<ChevronRight />}
      />
      <DeleteAccountDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
