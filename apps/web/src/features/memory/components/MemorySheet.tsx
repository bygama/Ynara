"use client";

import { presentDetail } from "@ynara/core/features/memory";
import type { MemoryLayer } from "@ynara/shared-schemas";
import { useId, useState } from "react";
import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { DragSheet } from "@/components/kit/DragSheet";
import { useToast } from "@/components/kit/ToastStack";
import { cn } from "@/lib/cn";
import { useDeleteMemory, useMemoryRef, usePatchMemory } from "../api";
import { type MemNode, nodeFromItem, nodeKey } from "../net";
import { isLongQuote, LAYER_NODE_CLASS, nodeMeta, sensitiveLabel, sourceOf } from "../present";

/**
 * El recuerdo que pide la URL. `id` es el UUID (lo único que va a la URL); `ref`
 * es el identificador de la API (el UUID, o la `key` de una costumbre, que sale
 * de la lista): `null` mientras no se sabe. `missing`: la lista ya llegó y no
 * lo tiene (una costumbre olvidada o ajena).
 */
export type SheetTarget = {
  layer: MemoryLayer;
  id: string;
  ref: string | null;
  missing: boolean;
};

type Props = {
  /** El recuerdo abierto, o `null` (cerrada). */
  target: SheetTarget | null;
  /** Lo que ya trajo la lista, para no mostrar la hoja vacía mientras llega el detalle. */
  fallback: MemNode | undefined;
  now: Date;
  onClose: () => void;
  /** Se olvidó el recuerdo (después de cerrar la hoja). */
  onForgotten?: () => void;
  /**
   * El recuerdo que se abrió desde un punto de la red: su hoja entra con la
   * transición de vista, no con su animación. Otro recuerdo entra como siempre.
   */
  viaKey?: string | null;
};

/**
 * La hoja del recuerdo (demo `views.js → memorySheet`), que reemplaza a
 * `/memoria/[id]` en el diseño nuevo. Se lee primero: debajo del título, el
 * diamante de la capa con qué es y cuándo; la cita a todo el ancho (una frase
 * como título, un resumen en la letra de lectura); los temas; y de dónde salió,
 * con lo sensible rotulado con su plazo. «Corregir» solo en los hechos (los
 * momentos no se editan y las costumbres son un objeto); «Olvidar» con
 * confirmación. Si el recuerdo ya no está (lo olvidaste, venció o el enlace es
 * viejo), lo dice.
 */
export function MemorySheet({ target, fallback, now, onClose, onForgotten, viaKey = null }: Props) {
  // Mientras sale, la hoja sigue mostrando lo último que tuvo.
  const [last, setLast] = useState<SheetTarget | null>(target);
  if (
    target &&
    (target.layer !== last?.layer ||
      target.id !== last?.id ||
      target.ref !== last?.ref ||
      target.missing !== last?.missing)
  ) {
    setLast(target);
  }
  const shown = target ?? last;
  if (!shown) return null;
  return (
    <SheetFor
      key={nodeKey(shown.layer, shown.id)}
      target={shown}
      open={target !== null}
      fallback={fallback}
      now={now}
      onClose={onClose}
      onForgotten={onForgotten}
      viaNode={viaKey === nodeKey(shown.layer, shown.id)}
    />
  );
}

function SheetFor({
  target,
  open,
  fallback,
  now,
  onClose,
  onForgotten,
  viaNode,
}: {
  viaNode: boolean;
  target: SheetTarget;
  open: boolean;
  fallback: MemNode | undefined;
  now: Date;
  onClose: () => void;
  onForgotten?: () => void;
}) {
  const { layer, ref } = target;
  const toast = useToast();
  const errId = useId();
  // Las mutations necesitan el ref de la API; sin él no hay ítem y no se llaman.
  const patch = usePatchMemory(layer, ref ?? "");
  const remove = useDeleteMemory(layer, ref ?? "");
  // Solo pide mientras está abierta y el recuerdo sigue: cerrada, olvidándose u
  // olvidado no vuelve a buscarlo. Un 404 llega como `gone`, no como error.
  const lookup = useMemoryRef(ref ? { layer, ref } : null, {
    enabled: open && !remove.isPending && !remove.isSuccess,
  });
  const item = lookup.data?.status === "found" ? lookup.data.item : undefined;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [empty, setEmpty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const gone = target.missing || lookup.data?.status === "gone";
  const node = item ? nodeFromItem(layer, item) : fallback;
  const extra = item ? presentDetail(layer, item) : null;
  const canEdit = layer === "semantic" && Boolean(item);

  function startEdit() {
    if (!node) return;
    setDraft(node.text);
    setEmpty(false);
    setSaved(false);
    patch.reset();
    setEditing(true);
  }

  function save() {
    const content = draft.trim();
    if (!content) {
      setEmpty(true);
      return;
    }
    if (content === node?.text) {
      setEditing(false);
      return;
    }
    patch.mutate(
      { content },
      {
        onSuccess: () => {
          setEditing(false);
          setSaved(true);
        },
      },
    );
  }

  function forget() {
    remove.mutate(undefined, {
      onSuccess: () => {
        onClose();
        toast("Olvidado.");
        onForgotten?.();
      },
      onError: () => toast("No pude olvidarlo. Probá de nuevo.", { variant: "error" }),
    });
  }

  const fieldError = empty
    ? "Escribí algo para guardarlo, o tocá Cancelar."
    : patch.isError
      ? "No se pudo guardar. Probá de nuevo."
      : null;

  const footer = gone ? (
    <button type="button" className="y-btn y-btn-primary" onClick={onClose}>
      Listo
    </button>
  ) : editing ? (
    <>
      <button type="button" className="y-btn y-btn-ghost" onClick={() => setEditing(false)}>
        Cancelar
      </button>
      <button
        type="button"
        className="y-btn y-btn-primary"
        onClick={save}
        disabled={patch.isPending}
      >
        {patch.isPending ? "Guardando…" : "Guardar"}
      </button>
    </>
  ) : (
    <>
      <button
        type="button"
        className="y-btn y-btn-danger y-mem-forget"
        aria-haspopup="dialog"
        onClick={() => setConfirmOpen(true)}
        disabled={!item || remove.isPending}
      >
        Olvidar
      </button>
      {canEdit ? (
        <button type="button" className="y-btn y-btn-ghost" onClick={startEdit}>
          Corregir
        </button>
      ) : null}
      <button type="button" className="y-btn y-btn-primary" onClick={onClose}>
        Listo
      </button>
    </>
  );

  const sensitive = node ? sensitiveLabel(node) : null;

  return (
    <>
      <DragSheet
        open={open}
        onClose={onClose}
        title="Recuerdo"
        eyebrow={
          node && !gone ? (
            <span className="y-mem-kind">
              <i className={cn("y-mem-mark is-sm", LAYER_NODE_CLASS[node.layer])} aria-hidden />
              {nodeMeta(node, now)}
            </span>
          ) : undefined
        }
        footer={footer}
        className={viaNode ? "y-mem-via-node" : undefined}
      >
        {gone ? (
          <div className="y-empty">
            <b>Ya no está</b>
            Lo olvidaste o se borró solo. No queda nada de él en tu memoria.
          </div>
        ) : !node ? (
          lookup.isError ? (
            <div className="y-empty" role="alert">
              <b>No pude abrir este recuerdo</b>
              <span>Puede ser la conexión.</span>
              <button
                type="button"
                className="y-btn y-btn-ghost y-btn-sm"
                onClick={() => lookup.refetch()}
              >
                Reintentar
              </button>
            </div>
          ) : (
            <p className="y-muted" aria-busy="true">
              Buscando el recuerdo…
            </p>
          )
        ) : (
          <div className="y-mem-sheet">
            {editing ? (
              <div className="y-field">
                <textarea
                  className="y-textarea"
                  rows={4}
                  maxLength={4096}
                  aria-label="Texto del recuerdo"
                  aria-invalid={fieldError ? true : undefined}
                  aria-describedby={fieldError ? errId : undefined}
                  value={draft}
                  // biome-ignore lint/a11y/noAutofocus: al tocar «Corregir» se escribe acá.
                  autoFocus
                  onChange={(event) => {
                    setDraft(event.target.value);
                    if (event.target.value.trim()) setEmpty(false);
                  }}
                />
                {fieldError ? (
                  <p id={errId} className="y-field-error" role="alert">
                    {fieldError}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className={cn("y-mem-quote", isLongQuote(node.text) && "is-long")}>
                «{node.text}»
              </p>
            )}
            {!editing && saved ? (
              <p className="y-mem-saved" role="status">
                Listo, lo corregí.
              </p>
            ) : null}
            {!editing && extra && extra.tags.length > 0 ? (
              <ul className="y-chips y-mem-sheet-tags" aria-label="Sobre qué">
                {extra.tags.map((tag) => (
                  <li key={tag} className="y-chip">
                    {tag}
                  </li>
                ))}
              </ul>
            ) : null}
            {!editing ? (
              <p className="y-mem-source">
                <span>{sourceOf(node, extra?.mode)}</span>
                {sensitive ? <span className="y-mem-sensitive">{sensitive}</span> : null}
                {extra?.note && !sensitive ? <span>{extra.note}</span> : null}
              </p>
            ) : null}
          </div>
        )}
      </DragSheet>
      <ConfirmModal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="¿Olvidar este recuerdo?"
        text="Se va para siempre y no lo vuelvo a tener en cuenta. No se puede deshacer."
        confirm="Olvidar"
        danger
        onConfirm={forget}
      />
    </>
  );
}
