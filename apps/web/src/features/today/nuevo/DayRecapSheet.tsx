"use client";

import type { Recap } from "@ynara/shared-schemas";
import { Button } from "@/components/kit/Button";
import { DragSheet } from "@/components/kit/DragSheet";
import { EmptyState } from "@/components/kit/States";

type Props = {
  open: boolean;
  recap: Recap | undefined;
  onClose: () => void;
  /** Contarle el día a Ynara, cuando todavía no hay nada para resumir. */
  onTalk: () => void;
};

/**
 * «Cómo te fue hoy»: el resumen del día del backend (`GET /v1/recap`, plan del
 * 12/12, «Lo que el back ya tiene y la demo no muestra»). Se abre desde Hoy y, a la
 * noche, desde la carta de adelante de la pila.
 */
export function DayRecapSheet({ open, recap, onClose, onTalk }: Props) {
  const empty = !recap || (!recap.headline && recap.highlights.length === 0);
  return (
    <DragSheet
      open={open}
      onClose={onClose}
      title="Cómo te fue hoy"
      eyebrow={recap?.pending ? "El día sigue abierto: esto es lo de hasta ahora." : undefined}
      className="y-hoy-sheet"
      footer={
        <Button variant={empty ? "ghost" : "primary"} onClick={onClose}>
          Listo
        </Button>
      }
    >
      {empty ? (
        <EmptyState
          title="Todavía no hay mucho para contar."
          action={
            <Button variant="primary" onClick={onTalk}>
              Contame cómo te fue
            </Button>
          }
        >
          Cuando cierres pendientes o pase algo de tu agenda, te lo resumo acá.
        </EmptyState>
      ) : (
        <div className="y-hoy-recap">
          {recap?.headline ? <p className="y-subtitle">{recap.headline}</p> : null}
          {recap?.highlights.length ? (
            <ul className="y-hoy-recap-list">
              {recap.highlights.map((h, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: dos pueden decir lo mismo; no se reordenan.
                <li key={i}>{h}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </DragSheet>
  );
}
