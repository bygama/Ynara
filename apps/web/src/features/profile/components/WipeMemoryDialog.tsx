"use client";

import { ApiError } from "@ynara/core/api";
import type { MemoryWipePreview } from "@ynara/shared-schemas";
import { type ChangeEvent, useCallback, useEffect, useRef, useState } from "react";
import { Input } from "@/components/kit/Field";
import { TextField } from "@/components/ui/TextField";
import { useMemoryWipeExecute, useMemoryWipePreview } from "@/features/memory/api";
import { FEATURES } from "@/lib/features";
import { AccountAction, AccountActions, AccountSheet, AccountText } from "./accountDialog";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Callback opcional al completar el wipe con éxito. */
  onSuccess?: () => void;
};

const CONFIRM_WORD = "BORRAR";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Dialog de confirmación del wipe total de memoria (SAGRADO — regla #3).
 *
 * Flujo:
 *  1. Al abrirse, dispara el preview (`POST /v1/memory/wipe?dry_run=true`) para
 *     obtener los conteos actuales.
 *  2. Muestra cuántos recuerdos se borrarían por capa.
 *  3. Requiere que el usuario escriba exactamente "BORRAR" para habilitar el botón.
 *  4. Al confirmar, ejecuta el wipe con los `expected_*` del preview fresco.
 *  5. Si el backend responde 409 (los conteos cambiaron), re-trae el preview y
 *     muestra el aviso. No borra nada.
 *
 * Mientras borra no se cierra por ninguna vía: el resultado siempre cae a la vista.
 */
export function WipeMemoryDialog({ open, onClose, onSuccess }: Props) {
  const [confirmText, setConfirmText] = useState("");
  const [preview, setPreview] = useState<MemoryWipePreview | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);

  // Guard del doble click y del cierre: `isPending` recién cambia en el próximo render.
  const inFlight = useRef(false);

  const wipePreview = useMemoryWipePreview();
  const wipeExecute = useMemoryWipeExecute();

  // Refs estables de las funciones de mutation: las identidades de
  // `mutateAsync` y `reset` cambian en cada render de la mutation, así que
  // las capturamos en refs para usarlas dentro de effects sin incluirlas en
  // las deps (y disparar loops). Mismo patrón que el `onDismissRef` del Toast.
  const previewMutateRef = useRef(wipePreview.mutateAsync);
  previewMutateRef.current = wipePreview.mutateAsync;
  const previewResetRef = useRef(wipePreview.reset);
  previewResetRef.current = wipePreview.reset;
  const executeResetRef = useRef(wipeExecute.reset);
  executeResetRef.current = wipeExecute.reset;

  const loadPreview = useCallback(() => {
    // Si falla, lo dice `wipePreview.isError`, con «Reintentar».
    previewMutateRef
      .current()
      .then(setPreview)
      .catch(() => {});
  }, []);

  // Al abrir, trae el preview fresco. El reset del estado local NO va acá: vive
  // en `handleClose`, que corre en cada vía de cierre (botón Cancelar, backdrop,
  // Escape, y el cierre por éxito del wipe). Sacar el reset del effect evita el
  // render extra con estado stale entre commits (no-adjust/no-reset-state).
  useEffect(() => {
    if (open) loadPreview();
  }, [open, loadPreview]);

  // Cierre con limpieza: resetea el estado local y las mutations para que la
  // próxima apertura arranque limpia. Toda vía de cierre del Sheet pasa por acá.
  function handleClose() {
    if (inFlight.current) return;
    setConfirmText("");
    setPreview(null);
    setConflictMessage(null);
    previewResetRef.current();
    executeResetRef.current();
    onClose();
  }

  const canConfirm = confirmText === CONFIRM_WORD && preview !== null && !wipeExecute.isPending;

  async function handleConfirm() {
    if (!preview || inFlight.current) return;
    inFlight.current = true;
    setConflictMessage(null);
    try {
      await wipeExecute.mutateAsync({
        expected_semantic: preview.semantic,
        expected_episodic: preview.episodic,
        expected_procedural: preview.procedural,
      });
      inFlight.current = false;
      handleClose();
      onSuccess?.();
    } catch (err) {
      // 409: los conteos cambiaron desde el preview; re-trae y avisa.
      if (err instanceof ApiError && err.status === 409) {
        setConflictMessage(
          FEATURES.newDesign
            ? "Tu memoria cambió mientras tanto y no borré nada. Mirá los números y confirmá de nuevo."
            : ((err.body as { message?: string } | null)?.message ??
                "Los conteos cambiaron, revisá de nuevo."),
        );
        // Re-trae el preview con los conteos actuales para re-confirmar.
        try {
          const fresh = await previewMutateRef.current();
          setPreview(fresh);
        } catch {
          // Si el preview también falla, mantenemos el mensaje de 409.
        }
        setConfirmText("");
      }
      // Otros errores: `wipeExecute.error` ya está disponible para mostrar.
    } finally {
      inFlight.current = false;
    }
  }

  const loadingPreview = wipePreview.isPending && !preview;

  const nuevo = FEATURES.newDesign;
  const field = {
    label: `Escribí "${CONFIRM_WORD}" para confirmar`,
    value: confirmText,
    onChange: (e: ChangeEvent<HTMLInputElement>) => setConfirmText(e.target.value),
    placeholder: CONFIRM_WORD,
    autoComplete: "off",
  };

  return (
    <AccountSheet
      open={open}
      onClose={handleClose}
      title={nuevo ? "Borrar tu memoria" : "Borrar toda mi memoria"}
      description={
        nuevo
          ? "Esta acción es permanente y no se puede deshacer."
          : "Esta acción es permanente e irreversible."
      }
    >
      {/* Conteos del preview */}
      {loadingPreview ? (
        <AccountText tone="soft">
          {nuevo ? "Contando lo que hay…" : "Calculando conteos…"}
        </AccountText>
      ) : preview ? (
        <div
          className={
            nuevo
              ? "y-vos-count"
              : "rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-soft)] p-4"
          }
          aria-live="polite"
        >
          <AccountText>
            Vas a borrar{" "}
            <strong className={nuevo ? undefined : "text-[var(--color-error)]"}>
              {count(preview.total, "recuerdo", "recuerdos")}
            </strong>{" "}
            en total:
          </AccountText>
          <ul
            className={
              nuevo
                ? "y-muted"
                : "text-body-sm mt-2 list-inside list-disc space-y-0.5 text-[var(--color-ink-soft)]"
            }
          >
            <li>{count(preview.semantic, "hecho", "hechos")}</li>
            <li>{count(preview.episodic, "momento", "momentos")}</li>
            <li>{count(preview.procedural, "costumbre", "costumbres")}</li>
          </ul>
        </div>
      ) : wipePreview.isError ? (
        // Sin los números no se puede confirmar: sin esto, el diálogo quedaría trabado.
        <>
          <AccountText tone="error" role="alert">
            No pude contar lo que hay guardado. Fijate si tenés conexión y probá de nuevo.
          </AccountText>
          <AccountAction onClick={loadPreview}>Reintentar</AccountAction>
        </>
      ) : null}

      {/* Aviso de 409 */}
      {conflictMessage ? (
        <AccountText tone="error" role="alert">
          {conflictMessage}
        </AccountText>
      ) : null}

      {/* Error del execute (no 409) */}
      {wipeExecute.error &&
      !(wipeExecute.error instanceof ApiError && wipeExecute.error.status === 409) ? (
        <AccountText tone="error" role="alert">
          {nuevo
            ? "No pude borrar tu memoria. Fijate si tenés conexión y probá de nuevo."
            : "Ocurrió un error al borrar. Intentá de nuevo."}
        </AccountText>
      ) : null}

      {/* Campo de confirmación */}
      {nuevo ? (
        // Sin `disabled` mientras borra: el foco se iría del campo.
        <Input {...field} readOnly={wipeExecute.isPending} spellCheck={false} />
      ) : (
        <TextField {...field} disabled={wipeExecute.isPending} />
      )}

      <AccountActions>
        <AccountAction
          tone="danger"
          disabled={!canConfirm && !wipeExecute.isPending}
          pending={wipeExecute.isPending}
          pendingText="Borrando…"
          onClick={() => void handleConfirm()}
          aria-label="Confirmar borrado permanente de toda la memoria"
        >
          Borrar para siempre
        </AccountAction>
        <AccountAction onClick={handleClose} disabled={wipeExecute.isPending}>
          Cancelar
        </AccountAction>
      </AccountActions>
    </AccountSheet>
  );
}
