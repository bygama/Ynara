"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/kit/Button";
import { Segmented } from "@/components/kit/Segmented";
import { useToast } from "@/components/kit/ToastStack";
import { Switch } from "@/components/kit/Toggle";
import { useMemoryExport } from "@/features/memory/api";
import { useAccountExport, useUpdateMe } from "@/features/profile/api";
import {
  ACCOUNT_EXPORT_FILENAME,
  accountExportErrorMessage,
  downloadJson,
  MEMORY_EXPORT_FILENAME,
} from "@/features/profile/download";
import { qk } from "@/lib/queryKeys";
import { RETENTION_OPTIONS, type RetentionValue, SENSITIVE_RETENTION_LABEL } from "../tu-options";
import { VosGroup, VosRow } from "./parts";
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
 * «Datos y privacidad»: pausar la memoria, cuánto se guarda lo sensible, Google
 * Calendar, exportar la memoria y toda la cuenta, y la política. Todo a la vista: nada
 * de privacidad va plegado. Lo que borra está aparte (`VosDangerGroup`).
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
        toast("No pude guardar el cambio. Probá de nuevo.", { variant: "error" });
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
      toast("No pude exportar tu memoria. Probá de nuevo.", { variant: "error" });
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
    <VosGroup title="Datos y privacidad">
      <VosRow
        title="Pausar la memoria"
        sub="Mientras esté en pausa, no guardo nada nuevo de lo que charlemos."
        control={({ label, hint }) => (
          <Switch
            checked={memoryPaused}
            onChange={onMemoryPaused}
            aria-labelledby={label}
            aria-describedby={hint}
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
          <Button
            size="sm"
            state={memoryExport.isPending ? "loading" : "idle"}
            loadingText="Exportando…"
            onClick={exportMemory}
          >
            Exportar
          </Button>
        )}
      />
      <VosRow
        title="Descargar todos tus datos"
        sub="Perfil, memoria, agenda y más, en un archivo."
        control={() => (
          <Button
            size="sm"
            state={accountExport.isPending ? "loading" : "idle"}
            loadingText="Descargando…"
            onClick={exportAccount}
          >
            Descargar
          </Button>
        )}
      />
      <VosRow
        title="Política de privacidad"
        sub="Qué guardo, con quién lo comparto y cómo lo borrás."
        control={() => (
          <ButtonLink href="/privacidad" size="sm">
            Leer
          </ButtonLink>
        )}
      />
    </VosGroup>
  );
}
