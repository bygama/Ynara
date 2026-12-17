"use client";

import { useId } from "react";
import { useStartChat } from "@/features/chat/useStartChat";

/**
 * Comienzos de frase para contarle algo a Ynara (Memoria vacía o casi vacía). Cada
 * uno abre una charla en Productividad, el modo que guarda recuerdos, fija aunque la
 * persona prefiera «Automático», con el comienzo escrito en el campo: la persona lo
 * completa y lo manda. Nunca se manda solo (guardaría un dato inventado). Son
 * botones chicos, no filas con comillas: no se confunden con un recuerdo. No
 * repiten los ejemplos de la guía de uso.
 */
export const MEMORY_STARTERS = [
  "Cumplo años el ",
  "Mi hermana se llama ",
  "Me gusta que me hables ",
] as const;

/**
 * Con menos recuerdos que esto, la red casi no tiene de dónde tejer y Memoria
 * invita a contar más. La bienvenida deja hasta seis; con más, ya no insiste.
 */
export const FEW_MEMORIES = 6;

/** Memoria casi vacía: algo hay, pero poco. */
export function isFewMemories(count: number): boolean {
  return count > 0 && count < FEW_MEMORIES;
}

export function MemoryStarters({ lead }: { lead: string }) {
  const startChat = useStartChat();
  const id = useId();
  return (
    <div className="y-mem-starters">
      <p id={`${id}-lead`} className="y-row-sub">
        {lead}
      </p>
      <span id={`${id}-how`} hidden>
        Abre una charla con esto escrito, para que lo completes.
      </span>
      <fieldset className="y-mem-starter-row" aria-labelledby={`${id}-lead`}>
        {MEMORY_STARTERS.map((text) => (
          <button
            key={text}
            type="button"
            className="y-btn y-btn-ghost y-btn-sm"
            aria-describedby={`${id}-how`}
            onClick={() => startChat("productividad", text, { pinned: true })}
          >
            {text.trimEnd()}…
          </button>
        ))}
      </fieldset>
    </div>
  );
}
