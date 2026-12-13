"use client";

import { formatEntryDate, presentDetail, useMemoryRef } from "@ynara/core/features/memory";
import type { EpisodicMemoryOut, MemoryRef } from "@ynara/shared-schemas";
import Link from "next/link";
import { useId, useState } from "react";
import { memoryHref } from "@/components/frame/links";
import { KitIcon } from "@/components/kit/KitIcon";

/**
 * Adónde lleva un recuerdo: su hoja en Memoria. Una costumbre (procedural) va a
 * Memoria sin más: su referencia es la `key`, que es texto del recuerdo, y no va
 * en una URL (quedaría en el historial del navegador y en los pedidos al server).
 */
export function refHref(memoryRef: MemoryRef): string {
  return memoryRef.layer === "procedural" ? "/memoria" : memoryHref(memoryRef.ref, memoryRef.layer);
}

/** «Tenía a mano un recuerdo» / «Tenía a mano 3 recuerdos». */
export function memoryRefsLabel(count: number): string {
  return count === 1 ? "Tenía a mano un recuerdo" : `Tenía a mano ${count} recuerdos`;
}

/**
 * Los recuerdos que el turno tuvo a mano (`memory_refs` del `done`, DESIGN.md
 * §12): una línea plegada que dice cuántos y se abre para ver cuáles. Del backend
 * llegan solo la capa y la referencia; el texto de cada uno se pide recién al
 * abrir (`useMemoryRef`), queda solo en la caché en memoria de la pestaña y nunca
 * se loguea. Si ya no está (lo olvidaste o venció: 404), la fila lo dice.
 */
export function MemoryRefs({ refs }: { refs: readonly MemoryRef[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (refs.length === 0) return null;
  return (
    <div className="y-chat-why">
      <button
        type="button"
        className="y-chat-why-btn"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="y-dot" aria-hidden />
        {memoryRefsLabel(refs.length)}
      </button>
      <ul id={listId} className="y-chat-why-list" hidden={!open}>
        {open
          ? refs.map((r) => (
              <li key={`${r.layer}:${r.ref}`}>
                <MemoryRefRow memoryRef={r} />
              </li>
            ))
          : null}
      </ul>
    </div>
  );
}

function MemoryRefRow({ memoryRef }: { memoryRef: MemoryRef }) {
  const query = useMemoryRef(memoryRef);
  const [now] = useState(() => new Date());

  if (query.isPending) {
    return (
      <p className="y-chat-why-row is-wait" aria-busy="true">
        <span className="y-chat-why-text">Buscando el recuerdo…</span>
      </p>
    );
  }
  if (query.isError) {
    return (
      <p className="y-chat-why-row is-gone">
        <span className="y-chat-why-text">No pude traer este recuerdo. Probá más tarde.</span>
      </p>
    );
  }
  if (query.data.status === "gone") {
    return (
      <p className="y-chat-why-row is-gone">
        <span className="y-chat-why-text">Ya no está: lo olvidaste o venció.</span>
      </p>
    );
  }

  const { item } = query.data;
  const shown = presentDetail(memoryRef.layer, item);
  const episodic = memoryRef.layer === "episodic" ? (item as EpisodicMemoryOut) : null;
  const meta = [
    formatEntryDate(shown.dateIso, now),
    episodic?.is_sensitive ? `Sensible · se borra a los ${episodic.retention_days} días` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Link href={refHref(memoryRef)} className="y-chat-why-row">
      <span className="y-chat-why-text">{shown.quote}</span>
      <span className="y-chat-why-meta">{meta.charAt(0).toUpperCase() + meta.slice(1)}</span>
      <span className="y-chat-row-arrow" aria-hidden>
        <KitIcon name="flecha" size={16} />
      </span>
    </Link>
  );
}
