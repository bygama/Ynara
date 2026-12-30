"use client";

import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatedList } from "@/components/kit/AnimatedList";
import { Button } from "@/components/kit/Button";
import { Segmented } from "@/components/kit/Segmented";
import { EmptyState, LoadError, Skeleton } from "@/components/kit/States";
import type { MemNode } from "../net";
import { countLabel, groupNodes, type MemGrouping } from "../present";
import { MemoryRow, type RowActions } from "./MemoryRow";

const GROUPINGS: readonly { value: MemGrouping; label: string }[] = [
  { value: "date", label: "Por fecha" },
  { value: "topic", label: "Por tema" },
];

/** Lo que se parece a lo buscado entre los recuerdos que todavía no se trajeron. */
export type FartherMatches = {
  nodes: readonly MemNode[];
  isPending: boolean;
  isError: boolean;
  /** Se buscó demasiado seguido. */
  tooMany: boolean;
  refetch: () => unknown;
};

type Props = RowActions & {
  /** Lo que se trajo y pasa el filtro y la búsqueda. */
  nodes: readonly MemNode[];
  /** Cuántos del filtro se ven (al buscar, en cuántos se busca), y cuántos hay de verdad. */
  loaded: number;
  total: number;
  /** Cambia con el filtro y la búsqueda: ahí la lista es otra y no se anima. */
  view: string;
  searching: boolean;
  farther: FartherMatches | null;
  /** Trae los que siguen; `null` si ya están todos. */
  onMore: (() => Promise<unknown>) | null;
  moreFailed: boolean;
  onRetryMore: () => unknown;
  /** Saca el filtro y la búsqueda. */
  onShowAll: () => void;
  selected: string | null;
  now: Date;
  /** Sobre Noche profunda (en el marco). */
  dark: boolean;
};

/**
 * Todos los recuerdos, en filas, agrupados por fecha o por tema. Dice cuántos hay de verdad:
 * mientras falten, los que se ven y «Ver más». Al buscar filtra lo que ya se trajo y, aparte
 * porque no es lo mismo, suma lo que el backend encuentra parecido entre los demás.
 */
export function MemoryAll({
  nodes,
  loaded,
  total,
  view,
  searching,
  farther,
  onMore,
  moreFailed,
  onRetryMore,
  onShowAll,
  selected,
  now,
  dark,
  ...actions
}: Props) {
  const id = useId();
  const [by, setBy] = useState<MemGrouping>("date");
  const [loading, setLoading] = useState(false);
  const groups = useMemo(() => groupNodes(nodes, by, now), [nodes, by, now]);

  // Con la última tanda «Ver más» se va: si tenía el foco, queda en cuántos son.
  const countRef = useRef<HTMLParagraphElement>(null);
  const asked = useRef(false);
  const complete = onMore === null;
  useEffect(() => {
    if (!complete || !asked.current) return;
    asked.current = false;
    if (document.activeElement === document.body) countRef.current?.focus({ preventScroll: true });
  }, [complete]);

  async function more() {
    if (!onMore) return;
    asked.current = true;
    setLoading(true);
    try {
      await onMore();
    } finally {
      setLoading(false);
    }
  }

  const count = searching
    ? `${nodes.length} ${nodes.length === 1 ? "coincide" : "coinciden"}${
        loaded < total ? ` en ${loaded} de ${total}` : ""
      }`
    : loaded < total
      ? `Viendo ${loaded} de ${total}`
      : countLabel(total);
  const noFarther = !farther || (!farther.isPending && !farther.isError && !farther.nodes.length);
  const row = (node: MemNode): ReactNode => (
    <MemoryRow {...actions} node={node} selected={node.key === selected} now={now} />
  );

  return (
    <section className="y-section y-mem-all" aria-labelledby={`${id}-t`}>
      <div className="y-mem-all-head">
        <div>
          <h2 id={`${id}-t`} className="y-section-title">
            Todos tus recuerdos
          </h2>
          <p ref={countRef} className="y-row-sub y-tnum" role="status" tabIndex={-1}>
            {count}
          </p>
        </div>
        {nodes.length > 1 ? (
          <Segmented
            label="Agrupar la lista"
            options={GROUPINGS}
            value={by}
            onChange={setBy}
            className={dark ? "is-dark" : undefined}
          />
        ) : null}
      </div>

      {groups.map((group, i) => (
        <section key={group.name} className="y-mem-group" aria-labelledby={`${id}-g${i}`}>
          <h3 id={`${id}-g${i}`} className="y-mem-group-t">
            {/* Mientras falten, el número sería el de lo que se trajo: va sin número. */}
            {group.name}{" "}
            {loaded < total ? null : <span className="y-tnum">{group.nodes.length}</span>}
          </h3>
          <AnimatedList
            key={`${by}|${view}`}
            items={group.nodes}
            itemKey={(n) => n.key}
            aria-labelledby={`${id}-g${i}`}
            className="y-mem-list"
          >
            {row}
          </AnimatedList>
        </section>
      ))}

      {nodes.length === 0 && noFarther ? (
        <EmptyState
          title={searching ? "No encontré nada con eso." : "No hay recuerdos de este tipo."}
          action={
            <Button
              size="sm"
              onClick={() => {
                onShowAll();
                // El botón se va con el cartel.
                countRef.current?.focus({ preventScroll: true });
              }}
            >
              Ver todos
            </Button>
          }
        />
      ) : null}

      {farther && !noFarther ? (
        <section className="y-mem-group" aria-labelledby={`${id}-f`}>
          <h3 id={`${id}-f`} className="y-mem-group-t">
            De más atrás, lo que más se parece
          </h3>
          {farther.isError ? (
            <LoadError title="No pude buscar en los de más atrás." onRetry={farther.refetch}>
              {farther.tooMany ? "Buscaste muchas veces seguidas. Esperá un minuto." : undefined}
            </LoadError>
          ) : farther.isPending ? (
            <Skeleton kind="row" count={2} label="Buscando en los de más atrás…" />
          ) : (
            <ul className="y-mem-list" aria-labelledby={`${id}-f`}>
              {farther.nodes.map((n) => (
                <li key={n.key}>{row(n)}</li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {moreFailed ? (
        <LoadError title="No pude traer los que siguen." onRetry={onRetryMore} />
      ) : onMore ? (
        <Button
          className="y-mem-next"
          state={loading ? "loading" : "idle"}
          loadingText="Trayendo más recuerdos…"
          onClick={more}
        >
          Ver más
        </Button>
      ) : null}
    </section>
  );
}
