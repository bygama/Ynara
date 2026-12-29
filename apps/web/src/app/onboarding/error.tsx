"use client";

import { StatusScreen } from "@/components/frame/StatusScreen";
import { Button, ButtonLink } from "@/components/kit/Button";

/**
 * Algo falló al dibujar un paso de la bienvenida. Lo que la persona ya completó sigue en
 * el borrador (`useOnboardingStore`): reintentar no lo pierde. No muestra el error.
 */
export default function OnboardingError({ reset }: { error: Error; reset: () => void }) {
  return (
    <StatusScreen
      alert
      title="No pude mostrar este paso"
      actions={
        <>
          <Button variant="primary" onClick={reset}>
            Reintentar
          </Button>
          <ButtonLink href="/onboarding/auth">Volver al inicio</ButtonLink>
        </>
      }
    >
      Lo que ya completaste sigue acá. Probá de nuevo.
    </StatusScreen>
  );
}
