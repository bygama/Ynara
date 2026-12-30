"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ActionMenu, type MenuEntry } from "@/components/kit/Menu";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { cn } from "@/lib/cn";
import { weekDays } from "../format";
import {
  type DayEvent,
  type DayReminder,
  lastDay,
  onDay,
  plural,
  reminderKey,
  reminderSlot,
  spanLabel,
} from "./day";
import { GoogleMark, type OpenEvent } from "./EventItem";
import { describeEvent } from "./eventView";
import { blockRows, dayBlocks, firstHour, weekBars } from "./grid";
import { capitalize, dayDiff, daysRange, hhmm, longDate, weekdayName, weekdayShort } from "./time";
import { useFillHeight } from "./useFillHeight";

type Props = {
  /** El día elegido: la semana es la suya, de lunes a domingo. */
  sel: Date;
  /** Las 00:00 de hoy. */
  today: Date;
  now: Date;
  events: readonly DayEvent[];
  reminders: readonly DayReminder[];
  /** Primera carga: la grilla con bloques vacíos donde irían los eventos. */
  loading?: boolean;
  onOpenEvent: OpenEvent;
  actionsFor: (event: DayEvent) => MenuEntry[];
  onOpenReminder: (reminder: DayReminder) => void;
  /** Tocar la cabecera de un día lo abre en la vista Día. */
  onOpenDay: (day: Date) => void;
  /** Tocar un hueco propone un evento ahí (el día y la media hora más cercana). */
  onAdd: (at: Date) => void;
};

const HOURS = Array.from({ length: 24 }, (_, h) => h);
/** Dónde caen los bloques vacíos de la carga: columna, hora y duración. Fijos, decorativos. */
const SKELETON: readonly (readonly [number, number, number])[] = [
  [0, 9, 1.5],
  [1, 11, 1],
  [1, 15, 2],
  [2, 10, 1],
  [3, 9, 2],
  [4, 14, 1],
  [5, 11, 1.5],
];

/** De qué día es lo de todo el día: en el celular la lista no lo pone bajo una columna. */
const allDayLabel = (e: DayEvent) =>
  dayDiff(lastDay(e), e.start) === 0
    ? `${capitalize(weekdayName(e.start))} ${e.start.getDate()}, todo el día`
    : spanLabel(e);

/**
 * La semana en grilla (DESIGN.md §8): de lunes a domingo, las horas a la izquierda, lo
 * de días enteros en una fila arriba y cada evento como un bloque en su hora, teñido con
 * el tinte de su modo. El diamante marca la hora de ahora, como el «Ahora» del hilo.
 *
 * Es una lista por día (cada día, su título y sus eventos en orden), y en el celular se
 * lee así, sin grilla. Con teclado es una sola parada de Tab: las flechas van de un
 * evento al de arriba o abajo y al día de al lado; Enter lo abre.
 */
export function WeekGrid({
  sel,
  today,
  now,
  events,
  reminders,
  loading,
  onOpenEvent,
  actionsFor,
  onOpenReminder,
  onOpenDay,
  onAdd,
}: Props) {
  const rootRef = useRef<HTMLElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const days = weekDays(sel);
  const first = days[0] ?? sel;
  const last = days[days.length - 1] ?? sel;
  const bars = weekBars(events, days);
  // Un recordatorio comparte la grilla con los eventos: a su hora y repartiéndose el ancho.
  const byKey = new Map(reminders.map((r) => [reminderKey(r), r]));
  const timedItems = [...events, ...reminders.map(reminderSlot)];
  const columns = days.map((day) => dayBlocks(timedItems, day));
  const todayCol = days.findIndex((d) => d.getTime() === today.getTime());
  const nowHour = now.getHours() + now.getMinutes() / 60;
  const startHour = firstHour(timedItems, days);
  // En el celular la lista de la semana de hoy arranca en hoy: si de hoy al domingo no
  // queda nada, lo dice (lo anterior está en las cabeceras). Con la semana entera vacía
  // ya lo dice la línea de estado («Nada agendado esta semana.»): no se repite.
  const restEmpty =
    !loading &&
    todayCol > 0 &&
    (bars.length > 0 || columns.some((blocks) => blocks.length > 0)) &&
    columns.slice(todayCol).every((blocks) => !blocks.length) &&
    !bars.some((b) => b.col + b.span > todayCol);

  // ── Una sola parada de Tab: la última que tuvo el foco (o la cabecera del día elegido). ──
  const selCol = Math.max(
    0,
    days.findIndex((d) => d.getTime() === sel.getTime()),
  );
  const [cursor, setCursor] = useState<string | null>(null);
  const ids = new Set<string>([
    ...days.map((_, c) => `h${c}`),
    ...bars.map((b) => `b${b.event.key}`),
    ...columns.flatMap((blocks, c) => blocks.map((b) => `${c}:${b.event.key}`)),
  ]);
  const active = cursor && ids.has(cursor) ? cursor : `h${selCol}`;

  const onKeyDown = (ev: KeyboardEvent<HTMLButtonElement>) => {
    const root = rootRef.current;
    if (!root) return;
    const cur = ev.currentTarget;
    const col = Number(cur.dataset.col);
    const at = Number(cur.dataset.at);
    // Solo lo que se ve: en el celular, los días que ya pasaron no están en la lista.
    const inCol = (c: number) =>
      [...root.querySelectorAll<HTMLElement>(`[data-col="${c}"]`)]
        .filter((el) => {
          const day = el.closest<HTMLElement>(".y-agenda-wk-col, .y-agenda-wk-allday > li");
          return !day || getComputedStyle(day).display !== "none";
        })
        .sort((a, b) => Number(a.dataset.at) - Number(b.dataset.at));
    let target: HTMLElement | undefined;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      const list = inCol(col);
      target = list[list.indexOf(cur) + (ev.key === "ArrowDown" ? 1 : -1)];
    } else if (ev.key === "Home") {
      target = inCol(col)[0];
    } else if (ev.key === "End") {
      const list = inCol(col);
      target = list[list.length - 1];
    } else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      const list = inCol(col + (ev.key === "ArrowRight" ? 1 : -1));
      // Desde un evento, al más cercano en hora del día de al lado; si no tiene, a su cabecera.
      const timed = list.filter((el) => Number(el.dataset.at) >= 0);
      target =
        at >= 0 && timed.length
          ? timed.reduce((best, el) =>
              Math.abs(Number(el.dataset.at) - at) < Math.abs(Number(best.dataset.at) - at)
                ? el
                : best,
            )
          : list[0];
    } else {
      return;
    }
    // La tecla es de la grilla aunque no haya adónde ir: nunca scrollea la caja por su cuenta.
    ev.preventDefault();
    if (!target || target === cur) return;
    target.focus({ preventScroll: true });
    // La cabecera queda pegada arriba de la caja: siempre a la vista. Lo demás se trae
    // a la vista, sin quedar bajo ella ni bajo el velo (`scroll-padding`).
    const pinned =
      getComputedStyle(root).overflowY === "auto" && target.closest(".y-agenda-wk-top");
    if (!pinned) target.scrollIntoView?.({ block: "nearest" });
  };
  /** Lo que hace navegable a un botón: su columna, su hora (la cabecera y lo de día entero, antes) y el foco. */
  const nav = (id: string, col: number, at: number) => ({
    "data-col": col,
    "data-at": at,
    tabIndex: active === id ? 0 : -1,
    onKeyDown,
    onFocus: () => setCursor(id),
  });

  // En el marco la grilla scrollea en su caja y la caja llena lo que queda del panel
  // hasta el velo del campo global: un solo scroll, nunca dos. En el celular no hay
  // caja: es una lista y scrollea la página.
  useFillHeight(rootRef);

  // Lo que queda fuera de la caja se anuncia con un velo, arriba (bajo la cabecera
  // pegada) y al pie. La caja sabe cuánto mide su cabecera para que el foco no quede
  // debajo de ella (`scroll-padding-top`).
  const edgesRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const box = rootRef.current;
    if (!box) return;
    const top = box.querySelector<HTMLElement>(".y-agenda-wk-top");
    const edges = () => {
      const scrolls = box.scrollHeight > box.clientHeight + 1;
      box.toggleAttribute("data-above", scrolls && box.scrollTop > 1);
      box.toggleAttribute(
        "data-below",
        scrolls && box.scrollTop + box.clientHeight < box.scrollHeight - 1,
      );
      const head = `${top?.offsetHeight ?? 0}px`;
      if (box.style.getPropertyValue("--wk-top") !== head) box.style.setProperty("--wk-top", head);
    };
    edgesRef.current = edges;
    edges();
    box.addEventListener("scroll", edges, { passive: true });
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(edges);
    watch?.observe(box);
    return () => {
      box.removeEventListener("scroll", edges);
      watch?.disconnect();
      edgesRef.current = () => {};
    };
  }, []);
  useLayoutEffect(() => edgesRef.current());

  // Al entrar (y al cambiar de semana), la grilla arranca cerca de lo primero del día;
  // si hoy está en la semana y la hora de ahora queda fuera, baja hasta dejarla a la
  // vista. Scrollea la caja de la grilla, no el panel. En el celular no hay caja: es una
  // lista, y arranca en hoy (lo de los días que ya pasaron se ve tocando su cabecera).
  const week = first.getTime();
  const place = useRef({ startHour, nowHour, todayCol });
  place.current = { startHour, nowHour, todayCol };
  // biome-ignore lint/correctness/useExhaustiveDependencies: se acomoda una vez por semana y cuando llegan sus eventos, no en cada minuto.
  useEffect(() => {
    const box = rootRef.current;
    const grid = gridRef.current;
    if (!box || !grid) return;
    if (box.scrollHeight <= box.clientHeight) return;
    const at = place.current;
    const hour = grid.offsetHeight / 24;
    // Lo que se ve de la grilla: la caja menos la cabecera pegada arriba.
    const seen = box.clientHeight - (box.scrollHeight - grid.offsetHeight);
    // Media hora de aire arriba: lo primero no queda bajo el velo de la cabecera.
    let top = at.startHour * hour - hour / 2;
    if (at.todayCol >= 0 && at.nowHour * hour > top + seen - hour) {
      top = at.nowHour * hour - seen / 3;
    }
    box.scrollTop = Math.max(0, top);
    edgesRef.current();
  }, [week, loading]);

  const addAt = (day: Date) => (ev: MouseEvent<HTMLButtonElement>) => {
    const box = ev.currentTarget.getBoundingClientRect();
    // Sin puntero (un lector de pantalla), las 9.
    const hour = ev.detail && box.height ? ((ev.clientY - box.top) / box.height) * 24 : 9;
    const half = Math.min(47, Math.max(0, Math.floor(hour * 2)));
    const at = new Date(day);
    at.setHours(Math.floor(half / 2), half % 2 ? 30 : 0, 0, 0);
    onAdd(at);
  };

  return (
    <section
      ref={rootRef}
      className="y-agenda-wk"
      aria-label={`Semana del ${daysRange(first, last)}`}
      aria-busy={loading || undefined}
    >
      <div className="y-agenda-wk-top">
        <div className="y-agenda-wk-heads">
          {days.map((d, c) => {
            const count = onDay(events, d).length;
            const rems = onDay(reminders, d).length;
            return (
              <button
                key={d.getTime()}
                type="button"
                className={cn("y-agenda-wk-head y-press", c === todayCol && "is-today")}
                aria-current={c === todayCol ? "date" : undefined}
                aria-label={`${longDate(d)}${count ? `, ${plural(count, "evento", "eventos")}` : ""}${
                  rems ? `, ${plural(rems, "recordatorio", "recordatorios")}` : ""
                }`}
                onClick={() => onOpenDay(d)}
                {...nav(`h${c}`, c, -2)}
              >
                <span aria-hidden>{weekdayShort(d)}</span>
                <b aria-hidden>{d.getDate()}</b>
              </button>
            );
          })}
        </div>
        {bars.length ? (
          <ul className="y-agenda-wk-allday" aria-label="Todo el día">
            {bars.map(({ event: e, col, span, row, before, after }) => (
              <li
                key={e.key}
                className={cn(col + span <= todayCol && "is-before")}
                style={{ "--col": col, "--span": span, "--row": row } as CSSProperties}
              >
                <ActionMenu label={`Acciones de ${e.title}`} items={actionsFor(e)}>
                  <button
                    type="button"
                    className={cn(
                      "y-agenda-blk is-allday y-press",
                      e.end <= now && "is-past",
                      before && "is-cut-l",
                      after && "is-cut-r",
                    )}
                    style={describeEvent(e, now).style}
                    data-ev={e.id}
                    data-mode={e.mode ?? undefined}
                    onClick={() => onOpenEvent(e)}
                    {...nav(`b${e.key}`, col, -1)}
                  >
                    <i aria-hidden />
                    <span className="y-agenda-blk-title">
                      {e.title}
                      {describeEvent(e, now).google ? <GoogleMark /> : null}
                    </span>
                    {/* Los espacios separan las partes del nombre accesible; la grilla los ignora. */}{" "}
                    <span className="y-agenda-blk-when">{allDayLabel(e)}</span>
                  </button>
                </ActionMenu>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div ref={gridRef} className="y-agenda-wk-grid">
        <div className="y-agenda-wk-hours" aria-hidden>
          {HOURS.map((h) => (
            <span key={h}>{h ? `${String(h).padStart(2, "0")}:00` : null}</span>
          ))}
        </div>
        <div className="y-agenda-wk-lines" aria-hidden>
          {HOURS.map((h) => (
            <i key={h} />
          ))}
        </div>
        <ol className="y-agenda-wk-cols">
          {days.map((d, c) => {
            const blocks = columns[c] ?? [];
            const ghosts = loading ? SKELETON.filter(([col]) => col === c) : [];
            return (
              <li
                key={d.getTime()}
                className={cn(
                  "y-agenda-wk-col",
                  c === todayCol && "is-today",
                  c < todayCol && "is-before",
                  !blocks.length && !ghosts.length && "is-empty",
                )}
              >
                <h2 className="y-agenda-wk-dayname">{longDate(d)}</h2>
                <button
                  type="button"
                  className="y-agenda-wk-slot"
                  tabIndex={-1}
                  aria-label={`Sumar un evento el ${longDate(d).toLowerCase()}`}
                  onClick={addAt(d)}
                />
                {c === todayCol ? (
                  <div
                    className="y-agenda-wk-now"
                    style={{ "--from": nowHour } as CSSProperties}
                    aria-hidden
                  >
                    <YnaraDiamond size={24} state="rest" />
                  </div>
                ) : null}
                {blocks.length ? (
                  <ul>
                    {blocks.map(({ event: e, from, len, lane }) => {
                      const rows = blockRows(len);
                      const rem = byKey.get(e.key);
                      const view = describeEvent(e, now);
                      const block = (
                        <button
                          type="button"
                          className={cn(
                            "y-agenda-blk y-press",
                            rows < 2 && "is-short",
                            lane.cols > 1 && "is-narrow",
                            rem ? cn("is-rem", rem.done && "is-done") : view.past && "is-past",
                          )}
                          style={
                            {
                              ...view.style,
                              "--from": from,
                              "--len": len,
                              "--lane": lane.col,
                              "--lanes": lane.cols,
                              "--lines": rows,
                            } as CSSProperties
                          }
                          data-ev={e.id}
                          data-mode={e.mode ?? undefined}
                          onClick={() => (rem ? onOpenReminder(rem) : onOpenEvent(e))}
                          {...nav(`${c}:${e.key}`, c, from)}
                        >
                          <i aria-hidden />
                          {/* En el celular el texto se reparte en la fila del hilo
                                (hora, nodo, título); en la grilla es un solo texto, la
                                hora primero, como en el hilo. */}
                          <span className="y-agenda-blk-text">
                            <time dateTime={e.start.toISOString()}>
                              {hhmm(e.start)}
                              <span className="sr-only">
                                {rem ? ", recordatorio" : ` a ${hhmm(e.end)}`}
                              </span>
                            </time>{" "}
                            <span className="y-agenda-blk-title">
                              {e.title}
                              {view.google ? <GoogleMark /> : null}
                            </span>
                          </span>
                        </button>
                      );
                      return (
                        <li key={e.key}>
                          {rem ? (
                            block
                          ) : (
                            <ActionMenu label={`Acciones de ${e.title}`} items={actionsFor(e)}>
                              {block}
                            </ActionMenu>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {ghosts.map(([, from, len]) => (
                  <i
                    key={from}
                    className="y-skel y-agenda-skel"
                    style={{ "--from": from, "--len": len } as CSSProperties}
                    aria-hidden
                  />
                ))}
              </li>
            );
          })}
        </ol>
      </div>
      {restEmpty ? <p className="y-row-sub y-agenda-wk-rest">Nada más esta semana.</p> : null}
      <i className="y-agenda-wk-floor" aria-hidden />
    </section>
  );
}
