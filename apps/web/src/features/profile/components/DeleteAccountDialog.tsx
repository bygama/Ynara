"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ApiError, parseRetryAfter } from "@ynara/core/api";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
import { TextField } from "@/components/ui/TextField";
import { useDeleteAccount } from "@/features/profile/api";
import { formatWait } from "@/features/profile/download";
import { clearWebSession } from "@/lib/session";
import { ChevronRight, SettingsRow } from "./settings-rows";

type Props = {
  open: boolean;
  onClose: () => void;
};

/**
 * Copy del error del borrado. 403: la contraseña no coincide. 429: pasó el techo de
 * intentos; el `Retry-After` del backend es la ventana entera del bucket, no lo que
 * falta, por eso el "como mucho" (mismo criterio que el export de la cuenta).
 */
export function deleteAccountErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) {
    return "La contraseña no es correcta.";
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
 * contraseña actual. Tras el 204 limpia la sesión local SIN volver a llamar al logout
 * (el backend ya revocó la sesión; un logout daría 401) y manda a la pantalla de
 * entrada, como el cierre de sesión.
 */
export function DeleteAccountDialog({ open, onClose }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const deleteAccount = useDeleteAccount();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Guard del doble click: `isPending` recién cambia en el próximo render.
  const inFlight = useRef(false);
  const resetRef = useRef(deleteAccount.reset);
  resetRef.current = deleteAccount.reset;

  // Toda vía de cierre pasa por acá: la contraseña no queda en el estado local ni en
  // las `variables` de la mutation.
  function handleClose() {
    setPassword("");
    setError(null);
    resetRef.current();
    onClose();
  }

  const pending = deleteAccount.isPending;
  const canConfirm = password !== "" && !pending;

  async function handleConfirm() {
    if (!canConfirm || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await deleteAccount.mutateAsync({ password });
      setPassword("");
      resetRef.current();
      clearWebSession(queryClient, { revokeRemote: false });
      router.push("/onboarding");
    } catch (err) {
      setError(deleteAccountErrorMessage(err));
    } finally {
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

        {error ? (
          <p role="alert" className="text-body-sm text-[var(--color-error)]">
            {error}
          </p>
        ) : null}

        <TextField
          label="Tu contraseña"
          type="password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
          autoComplete="current-password"
          disabled={pending}
        />

        <div className="flex flex-col gap-3 sm:flex-row-reverse">
          <Button
            variant="primary"
            fullWidth
            disabled={!canConfirm}
            onClick={handleConfirm}
            aria-label="Confirmar borrado permanente de mi cuenta"
            className="bg-[var(--color-error)] hover:opacity-90 disabled:hover:opacity-50"
          >
            {pending ? "Borrando…" : "Borrar mi cuenta"}
          </Button>
          <Button variant="ghost" fullWidth onClick={handleClose} disabled={pending}>
            Cancelar
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Fila «Borrar mi cuenta» de la tab Tú, con su dialog. Lleva su propio estado de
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
