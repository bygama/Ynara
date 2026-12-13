"use client";

import type { Recap } from "@ynara/shared-schemas";
import { DragSheet } from "@/components/kit/DragSheet";

type Props = {
  open: boolean;
  recap: Recap | undefined;
  onClose: () => void;
};

/**
 * «Cómo te fue hoy»: el resumen del día del backend (`GET /v1/recap`, plan del
 * 12/12, «Lo que el back ya tiene y la demo no muestra»). Se abre desde Hoy y, a la
 * noche, desde la carta de adelante de la pila.
 */
export function DayRecapSheet({ open, recap, onClose }: Props) {
  const empty = !recap || (!recap.headline && recap.highlights.length === 0);
  return (
    <DragSheet
      open={open}
      onClose={onClose}
      title="Cómo te fue hoy"
      eyebrow={recap?.pending ? "El día sigue abierto: esto es lo de hasta ahora." : undefined}
      className="y-hoy-sheet"
      footer={
        <button type="button" className="y-btn y-btn-primary" onClick={onClose}>
          Listo
        </button>
      }
    >
      {empty ? (
        <p className="y-empty">
          <b>Todavía no hay mucho para contar.</b>
          Cuando cierres pendientes o pase algo de tu agenda, te lo resumo acá.
        </p>
      ) : (
        <div className="y-hoy-recap">
          {recap?.headline ? <p className="y-subtitle">{recap.headline}</p> : null}
          {recap?.highlights.length ? (
            <ul className="y-hoy-recap-list">
              {recap.highlights.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </DragSheet>
  );
}
