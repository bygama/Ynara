"use client";

import {
  googleCalendarErrorMessage,
  useDisconnectGoogleCalendar,
  useGoogleCalendarStatus,
  useSyncGoogleCalendar,
} from "@ynara/core/features/integrations";
import { useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Sheet";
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
 * Google Calendar en «Tus datos» (ADR-041 D8): estado de la conexión, cuándo se actualizó,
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
          ? `Listo, entraron ${next.imported_count} eventos.`
          : "Google Calendar conectado.",
      ),
  });

  const revoked = state.status === "revoked";
  const connected = state.connected && !revoked;

  const sub = revoked
    ? "Perdimos el acceso a tu calendario. Reconectalo para seguir viendo tus eventos."
    : connected
      ? `Conectado, solo lectura. ${
          state.status === "error"
            ? "No pude actualizar la última vez."
            : updatedCopy(state.last_synced_at)
        }`
      : "Traé tus eventos para verlos en Hoy y en Agenda. Solo lectura: no escribo nada en Google.";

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
      setConfirmOpen(false);
      toast("Desconectamos Google Calendar y sacamos sus eventos.");
    } catch (error) {
      toast(googleCalendarErrorMessage(error), { variant: "error" });
    }
  }

  const disconnectButton = (
    <button
      type="button"
      className="y-btn y-btn-danger y-btn-sm"
      aria-haspopup="dialog"
      onClick={() => setConfirmOpen(true)}
    >
      Desconectar
    </button>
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
        </div>
        <span className="y-vos-calendar-actions">
          {connected ? (
            <>
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm"
                onClick={refresh}
                disabled={sync.isPending}
              >
                {sync.isPending ? "Actualizando…" : "Actualizar"}
              </button>
              {disconnectButton}
            </>
          ) : (
            <>
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm"
                onClick={google.connect}
                disabled={!google.ready || google.busy}
              >
                {google.saving
                  ? "Conectando…"
                  : google.phase === "retry"
                    ? "Terminar de conectar"
                    : revoked
                      ? "Reconectar"
                      : "Conectar"}
              </button>
              {/* Revocada también se puede desconectar: así se sacan los eventos importados. */}
              {revoked ? disconnectButton : null}
            </>
          )}
        </span>
      </div>
      <Sheet
        open={confirmOpen}
        onClose={() => (disconnect.isPending ? undefined : setConfirmOpen(false))}
        title="Desconectar Google Calendar"
      >
        <div className="flex flex-col gap-5">
          <p className="text-body text-[var(--color-ink)]">
            Dejo de leer tu calendario y saco de Ynara los eventos que traje de Google. Tus eventos
            en Google no se tocan.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row-reverse">
            <Button
              variant="primary"
              fullWidth
              onClick={confirmDisconnect}
              disabled={disconnect.isPending}
            >
              {disconnect.isPending ? "Desconectando…" : "Desconectar"}
            </Button>
            <Button
              variant="ghost"
              fullWidth
              onClick={() => setConfirmOpen(false)}
              disabled={disconnect.isPending}
            >
              Cancelar
            </Button>
          </div>
        </div>
      </Sheet>
    </>
  );
}
