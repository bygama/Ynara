"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { Segmented } from "@/components/kit/Segmented";
import { useToast } from "@/components/kit/ToastStack";
import { useMemoryExport } from "@/features/memory/api";
import { useAccountExport, useUpdateMe } from "@/features/profile/api";
import {
  ACCOUNT_EXPORT_FILENAME,
  accountExportErrorMessage,
  downloadJson,
  MEMORY_EXPORT_FILENAME,
} from "@/features/profile/download";
import { qk } from "@/lib/queryKeys";
import { DeleteAccountDialog } from "../DeleteAccountDialog";
import { RETENTION_OPTIONS, type RetentionValue, SENSITIVE_RETENTION_LABEL } from "../tu-options";
import { WipeMemoryDialog } from "../WipeMemoryDialog";
import { VosGroup, VosRow, VosSwitch } from "./parts";
import { VosCalendarRow } from "./VosCalendarRow";

type Props = {
  /** Pausa de la memoria (con lo elegido acá) y cómo cambiarla. */
  memoryPaused: boolean;
  onMemoryPaused: (paused: boolean) => void;
  /** Días de retención de lo sensible que trajo `me` (o `undefined` si no llegó). */
  serverRetention: number | undefined;
  /** Llegó `me`: hasta entonces la pausa y la retención no se tocan. */
  ready: boolean;
};

function retentionValue(days: number | undefined): RetentionValue {
  const value = String(days ?? 365);
  return RETENTION_OPTIONS.some((o) => o.value === value) ? (value as RetentionValue) : "365";
}

/**
 * «Tus datos»: pausar la memoria, cuánto se guarda lo sensible, exportar la
 * memoria y toda la cuenta, borrar la memoria y borrar la cuenta. Los dos
 * borrados piden confirmación explícita en sus diálogos de siempre (el de la
 * memoria con la vista previa y la palabra; el de la cuenta con la contraseña o
 * Google).
 */
export function VosDataGroup({ memoryPaused, onMemoryPaused, serverRetention, ready }: Props) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const updateMe = useUpdateMe();
  const memoryExport = useMemoryExport();
  const accountExport = useAccountExport();
  // Guard del doble clic: `isPending` recién cambia en el próximo render y los
  // dos exports comparten la cuota del backend.
  const exporting = useRef(false);
  const [wipeOpen, setWipeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Lo elegido acá mientras el servidor no lo confirma.
  const [retentionDraft, setRetentionDraft] = useState<RetentionValue | null>(null);
  const retention = retentionDraft ?? retentionValue(serverRetention);

  function changeRetention(value: RetentionValue) {
    if (!ready || updateMe.isPending) return;
    setRetentionDraft(value);
    // Si el servidor lo rechaza, vuelve a lo guardado: es un ajuste de privacidad
    // y no puede mostrar algo que no quedó.
    updateMe.mutateAsync({ retention_sensitive_days: Number(value) }).then(
      (user) => {
        // `me` ya trae lo guardado: el borrador sobra.
        queryClient.setQueryData(qk.profile.me(), user);
        setRetentionDraft(null);
      },
      () => {
        setRetentionDraft(null);
        toast("No se pudo guardar el cambio.", { variant: "error" });
      },
    );
  }

  async function exportMemory() {
    if (exporting.current) return;
    exporting.current = true;
    try {
      downloadJson(await memoryExport.mutateAsync(), MEMORY_EXPORT_FILENAME);
      toast("Tu memoria se descargó.");
    } catch {
      toast("No se pudo exportar la memoria.", { variant: "error" });
    } finally {
      exporting.current = false;
    }
  }

  async function exportAccount() {
    if (exporting.current) return;
    exporting.current = true;
    try {
      // Al archivo va el JSON crudo del backend, no el parseado (ver el hook).
      const { raw } = await accountExport.mutateAsync();
      downloadJson(raw, ACCOUNT_EXPORT_FILENAME);
      toast("Tus datos se descargaron.");
    } catch (error) {
      toast(accountExportErrorMessage(error), { variant: "error" });
    } finally {
      exporting.current = false;
    }
  }

  return (
    <VosGroup title="Tus datos">
      <VosRow
        title="Pausar la memoria"
        sub="Mientras esté en pausa, no guardo nada nuevo de lo que charlemos."
        control={({ label, hint }) => (
          <VosSwitch
            checked={memoryPaused}
            onChange={onMemoryPaused}
            labelledBy={label}
            describedBy={hint}
            disabled={!ready}
          />
        )}
      />
      <div className="y-row y-vos-stack">
        <div className="y-row-main">
          <span className="y-row-title">{SENSITIVE_RETENTION_LABEL}</span>
          <span className="y-row-sub">
            Lo sensible son los momentos de tus charlas más personales, como las de Bienestar.
            Pasado ese tiempo se borran solos.
          </span>
        </div>
        {/* El segmentado del kit no tiene `disabled`: el `fieldset` deshabilita sus opciones. */}
        <fieldset className="y-vos-fieldset" disabled={!ready}>
          <Segmented
            label={SENSITIVE_RETENTION_LABEL}
            options={RETENTION_OPTIONS}
            value={retention}
            onChange={changeRetention}
          />
        </fieldset>
      </div>
      <VosCalendarRow />
      <VosRow
        title="Exportar tu memoria"
        sub="Todo lo que recuerdo de vos, en un archivo."
        control={() => (
          <button
            type="button"
            className="y-btn y-btn-ghost y-btn-sm"
            onClick={exportMemory}
            disabled={memoryExport.isPending}
          >
            {memoryExport.isPending ? "Exportando…" : "Exportar"}
          </button>
        )}
      />
      <VosRow
        title="Descargar todos tus datos"
        sub="Perfil, memoria, agenda y más, en un archivo."
        control={() => (
          <button
            type="button"
            className="y-btn y-btn-ghost y-btn-sm"
            onClick={exportAccount}
            disabled={accountExport.isPending}
          >
            {accountExport.isPending ? "Descargando…" : "Descargar"}
          </button>
        )}
      />
      <VosRow
        title="Política de privacidad"
        sub="Qué guardo, con quién lo comparto y cómo lo borrás."
        control={() => (
          <Link href="/privacidad" className="y-btn y-btn-ghost y-btn-sm">
            Leer
          </Link>
        )}
      />
      <VosRow
        title="Borrar tu memoria"
        sub="Se borra todo lo que recuerdo. No se puede deshacer."
        control={() => (
          <button
            type="button"
            className="y-btn y-btn-danger y-btn-sm"
            aria-haspopup="dialog"
            onClick={() => setWipeOpen(true)}
          >
            Borrar
          </button>
        )}
      />
      <VosRow
        title="Borrar tu cuenta"
        sub="Se borra todo: cuenta, memoria, charlas y agenda. No se puede deshacer."
        control={() => (
          <button
            type="button"
            className="y-btn y-btn-danger y-btn-sm"
            aria-haspopup="dialog"
            onClick={() => setDeleteOpen(true)}
          >
            Borrar cuenta
          </button>
        )}
      />
      <WipeMemoryDialog
        open={wipeOpen}
        onClose={() => setWipeOpen(false)}
        onSuccess={() => toast("Memoria borrada.")}
      />
      <DeleteAccountDialog open={deleteOpen} onClose={() => setDeleteOpen(false)} />
    </VosGroup>
  );
}
