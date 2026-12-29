"use client";

import { Button } from "./Button";
import { EmptyStateCard } from "./EmptyStateCard";

type Props = { what: string; onRetry: () => void; retrying?: boolean };

/** Lo que se ve cuando no llegó un dato: qué falta y cómo volver a pedirlo. */
export function LoadError({ what, onRetry, retrying = false }: Props) {
  return (
    <EmptyStateCard
      title={`No pudimos cargar ${what}.`}
      hint="Puede ser la conexión o el servidor."
      action={
        <Button variant="secondary" onClick={onRetry} disabled={retrying}>
          {retrying ? "Reintentando…" : "Reintentar"}
        </Button>
      }
    />
  );
}
