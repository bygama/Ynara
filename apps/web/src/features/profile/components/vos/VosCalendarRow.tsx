"use client";

import {
  googleCalendarErrorMessage,
  useDisconnectGoogleCalendar,
  useGoogleCalendarStatus,
  useSyncGoogleCalendar,
} from "@ynara/core/features/integrations";
import { useState } from "react";
import { Button } from "@/components/kit/Button";
import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { useToast } from "@/components/kit/ToastStack";
import { useGoogleCalendarConnect } from "@/features/integrations/useGoogleCalendarConnect";
import { env } from "@/lib/env";
import { relativeTime } from "@/lib/relativeTime";

/** «Actualizada hace 5 min» (o «recién»). */
export function updatedCopy(lastSyncedAt: string | null, now: number = Date.now()): string {
  if (!lastSyncedAt) return "Todavía estoy trayendo tus eventos.";
  const when = relativeTime(Date.parse(lastSyncedAt), now);
  return when === "recién" ? "Actualizada recién." : `Actualizada ${when}.`;
}

/**
 * Google Calendar en «Datos y privacidad» (ADR-041 D8): estado de la conexión, cuándo se actualizó,
 * «Actualizar» y «Desconectar» (con confirmación), o «Reconectar» si Google revocó el acceso.
 * No se muestra sin `NEXT_PUBLIC_GOOGLE_CLIENT_ID` ni si el backend dice `available: false`.
 */
export function VosCalendarRow() {
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const status = useGoogleCalendarStatus({ enabled: Boolean(clientId) });
  if (!clientId || !status.data?.available) return null;
  return <CalendarRow clientId={clientId} state={status.data} />;
}

type RowProps = {
  clientId: string;
  state: NonNullable<ReturnType<typeof useGoogleCalendarStatus>["data"]>;
};

function CalendarRow({ clientId, state }: RowProps) {
  const toast = useToast();
  const sync = useSyncGoogleCalendar();
  const disconnect = useDisconnectGoogleCalendar();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const google = useGoogleCalendarConnect({
    clientId,
    onConnected: (next) =>
      toast(
        next.imported_count > 0
          ? next.imported_count === 1
            ? "Listo, entró 1 evento."
            : `Listo, entraron ${next.imported_count} eventos.`
          : "Google Calendar conectado.",
      ),
  });

  const revoked = state.status === "revoked";
  const connected = state.connected && !revoked;

  const sub = revoked
    ? "Perdí el acceso a tu calendario. Reconectalo para seguir viendo tus eventos."
    : connected
      ? `Conectado, solo lectura. ${
          state.status === "error"
            ? "No pude actualizar la última vez."
            : updatedCopy(state.last_synced_at)
        }`
      : "Leo tus eventos para mostrártelos en Hoy y en Agenda y tenerlos en cuenta cuando charlamos. No escribo nada en Google, y lo desconectás cuando quieras.";

  async function refresh() {
    try {
      await sync.mutateAsync();
    } catch (error) {
      toast(googleCalendarErrorMessage(error), { variant: "error" });
    }
  }

  async function confirmDisconnect() {
    try {
      await disconnect.mutateAsync();
      toast("Desconecté Google Calendar y saqué sus eventos.");
    } catch (error) {
      toast(googleCalendarErrorMessage(error), { variant: "error" });
    }
  }

  const disconnectButton = (
    <Button
      variant="danger"
      size="sm"
      aria-haspopup="dialog"
      state={disconnect.isPending ? "loading" : "idle"}
      loadingText="Desconectando…"
      onClick={() => setConfirmOpen(true)}
    >
      Desconectar
    </Button>
  );

  return (
    <>
      {/* Texto arriba y botones debajo (como la retención): la columna de Vos es angosta. */}
      <div className="y-row y-vos-stack">
        <div className="y-row-main">
          <span className="y-row-title">Google Calendar</span>
          <span className="y-row-sub">
            {sub}
            {google.message ? (
              <span role="alert" className="y-vos-calendar-error">
                {" "}
                {google.message}
              </span>
            ) : null}
          </span>
          {/* Antes de conectar: el cartel de Google asusta a quien no lo espera. */}
          {connected ? null : (
            <span className="y-row-sub">
              Si Google te avisa que la app no está verificada, elegí seguir: es normal por ahora.
            </span>
          )}
        </div>
        <span className="y-vos-calendar-actions">
          {connected ? (
            <>
              <Button
                size="sm"
                onClick={refresh}
                state={sync.isPending ? "loading" : "idle"}
                loadingText="Actualizando…"
              >
                Actualizar
              </Button>
              {disconnectButton}
            </>
          ) : (
            <>
              <Button
                size="sm"
                onClick={google.connect}
                disabled={!google.ready || google.phase === "popup"}
                state={google.saving ? "loading" : "idle"}
                loadingText="Conectando…"
              >
                {google.phase === "retry"
                  ? "Terminar de conectar"
                  : revoked
                    ? "Reconectar"
                    : "Conectar"}
              </Button>
              {/* Revocada también se puede desconectar: así se sacan los eventos importados. */}
              {revoked ? disconnectButton : null}
            </>
          )}
        </span>
      </div>
      <ConfirmModal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="¿Desconectar Google Calendar?"
        text="Dejo de leer tu calendario y saco de Ynara los eventos que traje de Google. Tus eventos en Google no se tocan."
        confirm="Desconectar"
        danger
        onConfirm={() => void confirmDisconnect()}
      />
    </>
  );
}
