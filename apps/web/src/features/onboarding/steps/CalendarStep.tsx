"use client";

import { useGoogleCalendarStatus } from "@ynara/core/features/integrations";
import type { GoogleCalendarState } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button as KitButton } from "@/components/kit/Button";
import { Button } from "@/components/ui/Button";
import { useGoogleCalendarConnect } from "@/features/integrations/useGoogleCalendarConnect";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import { StepFooter } from "../components/StepFooter";
import { StepShell } from "../components/StepShell";
import { CALENDAR_STEP_COPY } from "../constants";
import { useOnboardingStore } from "../store";

/** Cuántos eventos entraron, dicho sin inventar: con el conteo en cero todavía los está trayendo. */
export function importedCopy(state: GoogleCalendarState): string {
  // La sincronización de la conexión falló: está conectado, pero todavía no trajo nada.
  if (state.status === "error") {
    return "Conectamos tu calendario, pero todavía no pude traer los eventos. Lo vuelvo a intentar en un rato, o los actualizás desde Vos.";
  }
  if (state.imported_count > 0) {
    return state.imported_count === 1
      ? "Entró 1 evento de tu calendario."
      : `Entraron ${state.imported_count} eventos de tu calendario.`;
  }
  return state.last_synced_at
    ? "Conectado. No encontré eventos en estos días."
    : "Conectado. Estoy trayendo tus eventos, van a aparecer en Hoy y en Agenda.";
}

/**
 * «Traé tu calendario» (ADR-041 D8): conectar Google Calendar de solo lectura justo después
 * de crear la cuenta. Si la integración no está disponible (o el estado no llega) el paso se
 * salta solo: nunca bloquea el onboarding. Los pedidos llevan el token del draft: el user
 * store se llena recién al terminar.
 */
export function CalendarStep() {
  const router = useRouter();
  const goToName = () => {
    useOnboardingStore.getState().setStep("nombre");
    router.push("/onboarding/nombre");
  };
  const clientId = env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const token = useOnboardingStore((s) => s.authedToken);
  const status = useGoogleCalendarStatus({ token, enabled: Boolean(clientId && token) });
  const [connected, setConnected] = useState<GoogleCalendarState | null>(null);

  const skip = !clientId || !token || status.isError || status.data?.available === false;
  useEffect(() => {
    if (!token) {
      router.replace("/onboarding/auth");
      return;
    }
    if (skip) {
      useOnboardingStore.getState().setStep("nombre");
      router.replace("/onboarding/nombre");
    }
  }, [skip, token, router]);

  if (skip || !clientId || !status.data) {
    // Mientras llega el estado (o se redirige) la tarjeta ya está, sin botones.
    return (
      <StepShell
        title={CALENDAR_STEP_COPY.title}
        subtitle={CALENDAR_STEP_COPY.subtitle}
        className="is-pending"
      >
        <p role="status" className="text-body-sm y-muted">
          {skip ? "" : "Un momento…"}
        </p>
      </StepShell>
    );
  }

  return (
    <CalendarStepBody
      clientId={clientId}
      token={token}
      connected={connected}
      onConnected={setConnected}
      onContinue={() => goToName()}
    />
  );
}

function CalendarStepBody({
  clientId,
  token,
  connected,
  onConnected,
  onContinue,
}: {
  clientId: string;
  token: string | null;
  connected: GoogleCalendarState | null;
  onConnected: (state: GoogleCalendarState) => void;
  onContinue: () => void;
}) {
  const google = useGoogleCalendarConnect({ clientId, token, onConnected });
  const label = google.saving
    ? "Conectando…"
    : google.phase === "retry"
      ? "Terminar de conectar"
      : "Conectar Google Calendar";

  const actions = connected ? (
    <StepFooter nextLabel="Seguir" onNext={onContinue} />
  ) : (
    <StepFooter
      onBack={onContinue}
      backLabel="Ahora no"
      customNext={
        FEATURES.newDesign ? (
          <KitButton
            variant="primary"
            onClick={google.connect}
            disabled={!google.ready || google.busy}
          >
            {label}
          </KitButton>
        ) : (
          <Button
            fullWidth
            onClick={google.connect}
            disabled={!google.ready || google.busy}
            className="sm:w-auto sm:min-w-[220px]"
          >
            {label}
          </Button>
        )
      }
    />
  );

  return (
    <StepShell
      title={
        connected
          ? connected.status === "error"
            ? "Conectamos tu calendario"
            : "Tu calendario ya está acá"
          : CALENDAR_STEP_COPY.title
      }
      subtitle={connected ? importedCopy(connected) : CALENDAR_STEP_COPY.subtitle}
      footer={actions}
    >
      {connected ? null : <p className="text-body-sm y-muted">{CALENDAR_STEP_COPY.unverified}</p>}
      {/* Región viva siempre montada: los lectores anuncian el cambio de texto. */}
      <p role="status" className="text-body-sm y-muted">
        {google.saving ? "Trayendo tus eventos…" : ""}
      </p>
      {google.message ? (
        <p role="alert" className="text-body-sm text-[var(--color-error)]">
          {google.message}
        </p>
      ) : null}
    </StepShell>
  );
}
