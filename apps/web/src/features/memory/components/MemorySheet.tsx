"use client";

import { habitName, habitText, presentDetail } from "@ynara/core/features/memory";
import type { EpisodicMemoryOut, MemoryLayer, ProceduralMemoryOut } from "@ynara/shared-schemas";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useFrameActions } from "@/components/frame/FrameContext";
import { afterDialogs } from "@/components/kit/afterDialogs";
import { ConfirmModal } from "@/components/kit/ConfirmModal";
import { DragSheet } from "@/components/kit/DragSheet";
import { useToast } from "@/components/kit/ToastStack";
import { useReturnFocus } from "@/components/kit/useReturnFocus";
import { useBackendSessionStore } from "@/features/chat/backendSessions";
import { useChatStore } from "@/features/chat/store";
import { cn } from "@/lib/cn";
import { useDeleteMemory, useMemoryRef, usePatchMemory } from "../api";
import { type MemNode, nodeFromItem, nodeKey } from "../net";
import {
  deletesAfter,
  habitPresence,
  isLongQuote,
  LAYER_NODE_CLASS,
  LAYER_SINGULAR,
  momentDay,
  nodeMeta,
  sourceOf,
} from "../present";
import { MiniNet } from "./MiniNet";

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

/** Un recuerdo vinculado al que está abierto, con el porqué («Estudio», «Misma charla»). */
export type Neighbor = { node: MemNode; why: string };
/** Cuántos vecinos se muestran como mucho (los mismos que dibuja la red de la portada). */
export const MAX_NEAR = 4;

type Props = {
  /** Los vinculados al que está abierto. */
  near: readonly Neighbor[];
  /** Pasa a la hoja de otro recuerdo. */
  onOpen: (key: string) => void;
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
 * La hoja del recuerdo, que reemplaza a `/memoria/[id]` en el diseño nuevo. Se lee
 * primero: la portada sobre Noche profunda dice qué es y cuándo, y cada capa se cuenta a
 * su manera. Un hecho es su frase, con la red de lo que se le vincula; un momento es un
 * día y lo que pasó; una costumbre, qué notó Ynara y qué tan presente la tiene. Lo
 * sensible va solo: sin temas, sin vecinos y con la fecha en que se borra. Abajo, lo
 * cercano y de dónde salió. «Corregir» en los hechos y en las costumbres de un solo dato
 * (los momentos no se editan); «Olvidar» con confirmación. Si el recuerdo ya no está (lo
 * olvidaste, venció o el enlace es viejo), lo dice.
 */
export function MemorySheet({
  near,
  onOpen,
  target,
  fallback,
  now,
  onClose,
  onForgotten,
  viaKey = null,
}: Props) {
  // Mientras sale, la hoja sigue mostrando lo último que tuvo.
  const [last, setLast] = useState<SheetTarget | null>(target);
  const [lastNear, setLastNear] = useState(near);
  // Cada apertura es una hoja nueva: en lectura, sin el borrador de la vez anterior.
  const [wasOpen, setWasOpen] = useState(target !== null);
  const [opening, setOpening] = useState(0);
  if ((target !== null) !== wasOpen) {
    setWasOpen(target !== null);
    if (target) setOpening((n) => n + 1);
  }
  if (target && !sameNeighbors(near, lastNear)) setLastNear(near);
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
      key={`${nodeKey(shown.layer, shown.id)}#${opening}`}
      near={target ? near : lastNear}
      onOpen={onOpen}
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

const sameNeighbors = (a: readonly Neighbor[], b: readonly Neighbor[]) =>
  a.length === b.length && a.every((n, i) => n.node === b[i]?.node && n.why === b[i]?.why);

function SheetFor({
  near,
  onOpen,
  target,
  open,
  fallback,
  now,
  onClose,
  onForgotten,
  viaNode,
}: {
  near: readonly Neighbor[];
  onOpen: (key: string) => void;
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
  const { fillField } = useFrameActions();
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
  const habit = item && layer === "procedural" ? (item as ProceduralMemoryOut) : null;
  // Lo que se puede corregir: el texto de un hecho o el único dato de una costumbre.
  const single = habit ? habitText(habit) : null;
  const editable = item && layer === "semantic" ? (node?.text ?? null) : (single?.text ?? null);
  const [editRef, armBack] = useReturnFocus<HTMLButtonElement>();
  // Si esta hoja sigue a la vista: lo que tarda en guardarse o en olvidarse no puede cerrar
  // la de otro recuerdo, y si falla lo dice en un aviso.
  const live = useRef(false);
  useEffect(() => {
    live.current = open;
    return () => {
      live.current = false;
    };
  }, [open]);

  function stopEdit() {
    armBack();
    setEditing(false);
  }

  function startEdit() {
    if (editable === null) return;
    setDraft(editable);
    setEmpty(false);
    setSaved(false);
    patch.reset();
    setEditing(true);
  }

  async function save() {
    const content = draft.trim();
    if (!content) {
      setEmpty(true);
      return;
    }
    if (content === editable) {
      stopEdit();
      return;
    }
    try {
      await patch.mutateAsync(single ? { value: { [single.field]: content } } : { content });
      stopEdit();
      setSaved(true);
    } catch {
      // A la vista lo dice el campo (`patch.isError`).
      if (!live.current) toast("No pude corregirlo. Probá de nuevo.", { variant: "error" });
    }
  }

  async function forget() {
    try {
      await remove.mutateAsync();
    } catch {
      toast("No pude olvidarlo. Probá de nuevo.", { variant: "error" });
      return;
    }
    toast("Olvidado.");
    if (!live.current) return;
    onClose();
    onForgotten?.();
  }

  /** Deja el recuerdo citado en el campo global, sin mandarlo. */
  function talk() {
    if (!node) return;
    const { text } = node;
    onClose();
    const quote = isLongQuote(text) ? `${text.slice(0, 100).trimEnd()}…` : text;
    afterDialogs(() => fillField(`Sobre esto que recordás: «${quote}». `));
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
      <button
        type="button"
        className="y-btn y-btn-ghost"
        disabled={patch.isPending}
        onClick={stopEdit}
      >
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
      {node && !node.sensitive ? (
        <button type="button" className="y-btn y-btn-ghost" onClick={talk}>
          Charlar
        </button>
      ) : null}
      {editable !== null ? (
        <button ref={editRef} type="button" className="y-btn y-btn-primary" onClick={startEdit}>
          Corregir
        </button>
      ) : (
        <button type="button" className="y-btn y-btn-primary" onClick={onClose}>
          Listo
        </button>
      )}
    </>
  );

  const presence = habit ? habitPresence(habit) : null;
  // Lo que va en grande: el día de un momento; la frase de lo demás, si es una frase.
  const long = node ? isLongQuote(node.text) : false;
  const headline = !node
    ? undefined
    : node.layer === "episodic"
      ? momentDay(node, now)
      : !long
        ? node.text
        : habit
          ? habitName(habit)
          : undefined;
  // Lo que no entró en la portada. Una costumbre larga de un solo dato, ese dato.
  const body =
    !node || headline === node.text
      ? null
      : node.layer !== "procedural"
        ? node.text
        : (single?.text ?? null);
  const linked = node && !node.sensitive ? near : [];
  const drawn = node?.layer === "semantic" && linked.length > 0;

  return (
    <>
      <DragSheet
        open={open}
        onClose={onClose}
        title={editing ? "Corregir recuerdo" : "Recuerdo"}
        cover={
          node && !gone && !editing
            ? {
                surface: "noche",
                top: (
                  <span className="y-mem-kind">
                    {drawn ? null : (
                      <i
                        className={cn("y-mem-mark is-sm", LAYER_NODE_CLASS[node.layer])}
                        aria-hidden
                      />
                    )}
                    {node.layer === "episodic"
                      ? `${LAYER_SINGULAR.episodic}${node.sensitive ? " · Sensible" : ""}`
                      : nodeMeta(node, now)}
                  </span>
                ),
                art: drawn ? (
                  <MiniNet layers={linked.map((n) => n.node.layer)} />
                ) : presence ? (
                  <span className="y-mem-presence" aria-hidden>
                    {[1, 2, 3, 4, 5].map((step) => (
                      <i key={step} className={step <= presence.level ? "is-on" : undefined} />
                    ))}
                  </span>
                ) : undefined,
                headline,
              }
            : undefined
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
                  aria-label={habit ? habitName(habit) : "Texto del recuerdo"}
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
              <>
                {body ? (
                  <p className={cn("y-mem-quote", isLongQuote(body) && "is-long")}>{body}</p>
                ) : null}
                {saved ? (
                  <p className="y-mem-saved" role="status">
                    Listo, lo corregí.
                  </p>
                ) : null}
                {presence ? <p>{presence.text}</p> : null}
                {/* Los datos de una costumbre van acá solo si son varios y no entraron en la portada. */}
                {extra && extra.tags.length > 0 && !(habit && (single || !long)) ? (
                  <ul className="y-chips y-mem-sheet-tags" aria-label="Sobre qué">
                    {extra.tags.map((tag) => (
                      <li key={tag} className="y-chip">
                        {tag}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {node.sensitive && item ? (
                  <p>{deletesAfter(item as EpisodicMemoryOut, now)}</p>
                ) : null}
                {linked.length > 0 ? (
                  <section className="y-mem-near">
                    <h3>Recuerdos cercanos</h3>
                    <div className="y-mem-rel">
                      {linked.map(({ node: other, why }) => (
                        <button
                          key={other.key}
                          type="button"
                          className="y-mem-rel-row"
                          onClick={() => onOpen(other.key)}
                        >
                          <span className="y-mem-branch" aria-hidden />
                          <span className="y-mem-why">{why}</span>
                          <span className="y-mem-rel-text">{other.text}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
                <Origin node={node} text={sourceOf(node, extra?.mode)} />
              </>
            )}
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

/** De dónde salió: la charla, si está en este dispositivo, y si lo tuvo a mano al responder. */
function Origin({ node, text }: { node: MemNode; text: string }) {
  const { layer, ref, sessionId } = node;
  const locals = useBackendSessionStore((s) => s.byLocalId);
  const chat = useChatStore((s) =>
    sessionId
      ? Object.keys(s.sessions).find(
          // El mapa guarda solo la última sesión del backend; las anteriores quedan en los
          // mensajes (una charla en Automático puede pasar por varias).
          (id) =>
            locals[id] === sessionId ||
            s.messages[id]?.some((m) => m.backendSessionId === sessionId),
        )
      : undefined,
  );
  const used = useChatStore((s) => {
    let count = 0;
    for (const list of Object.values(s.messages)) {
      for (const m of list) {
        if (m.memoryRefs?.some((r) => r.layer === layer && r.ref === ref)) count += 1;
      }
    }
    return count;
  });
  return (
    <p className="y-mem-source">
      <span>
        {text}{" "}
        {chat ? (
          <Link href={`/chat/${encodeURIComponent(chat)}`} className="y-link-btn">
            Abrirla
          </Link>
        ) : null}
      </span>
      {used > 0 ? (
        <span>
          Lo tuve a mano en {used} {used === 1 ? "respuesta" : "respuestas"} de este dispositivo.
        </span>
      ) : null}
    </p>
  );
}
