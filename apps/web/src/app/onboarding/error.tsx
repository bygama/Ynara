"use client";

import Link from "next/link";
import { StatusScreen } from "@/components/frame/StatusScreen";
import { ButtonLink, Button as KitButton } from "@/components/kit/Button";
import { Button } from "@/components/ui/Button";
import { FEATURES } from "@/lib/features";

/**
 * Algo falló al dibujar un paso de la bienvenida. Lo que la persona ya completó sigue en
 * el borrador (`useOnboardingStore`): reintentar no lo pierde. No muestra el error.
 */
export default function OnboardingError({ reset }: { error: Error; reset: () => void }) {
  if (FEATURES.newDesign) {
    return (
      <StatusScreen
        alert
        title="No pude mostrar este paso"
        actions={
          <>
            <KitButton variant="primary" onClick={reset}>
              Reintentar
            </KitButton>
            <ButtonLink href="/onboarding/auth">Volver al inicio</ButtonLink>
          </>
        }
      >
        Lo que ya completaste sigue acá. Probá de nuevo.
      </StatusScreen>
    );
  }

  // El kit sin `data-ui="v2"` sale sin estilos: misma pantalla que `(app)/error.tsx`.
  return (
    <div
      role="alert"
      className="flex min-h-full flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    >
      <h1 className="text-title text-[var(--color-ink)]">No pude mostrar este paso</h1>
      <p className="max-w-[40ch] text-body text-[var(--color-ink-soft)]">
        Lo que ya completaste sigue acá. Probá de nuevo.
      </p>
      <div className="mt-2 flex items-center gap-3">
        <Button onClick={reset}>Reintentar</Button>
        <Link
          href="/onboarding/auth"
          className="text-button px-1 py-1 text-[var(--color-ink-soft)] underline decoration-[var(--color-ink-faint)] underline-offset-4 hover:text-[var(--color-ink)]"
        >
          Volver al inicio
        </Link>
      </div>
    </div>
  );
}
