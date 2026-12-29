import type { CSSProperties } from "react";
import type { HeatLevel } from "@/features/_shared/schemas";
import { fmtInt } from "@/lib/time";

type Cell = { date: string; count: number; level: HeatLevel };

/** Entran en un celular sin achicar el día más de lo que se puede tocar con la vista. */
const MIN_WEEKS = 12;
const MAX_WEEKS = 26;
const DAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const DAY_NAMES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
const MONTH = new Intl.DateTimeFormat("es-AR", { month: "short", timeZone: "UTC" });

const utc = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00Z`);
/** Lunes = 0. */
const weekday = (date: string) => (utc(date).getUTCDay() + 6) % 7;

/**
 * Las semanas que se muestran: siempre las últimas, desde la primera con uso. Así lo
 * reciente nunca queda afuera ni perdido entre meses vacíos.
 */
export function recentWeeks(cells: readonly Cell[]): Cell[][] {
  const weeks: Cell[][] = [];
  for (const cell of cells) {
    const current = weeks.at(-1);
    if (!current || weekday(cell.date) === 0) weeks.push([cell]);
    else current.push(cell);
  }
  const firstUsed = weeks.findIndex((week) => week.some((cell) => cell.count > 0));
  const used = firstUsed === -1 ? 0 : weeks.length - firstUsed;
  return weeks.slice(-Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, used)));
}

/** Una columna por semana y una fila por día. Entra siempre en su ancho, sin scroll. */
export function WeekMap({ cells }: { cells: readonly Cell[] }) {
  const weeks = recentWeeks(cells);
  const shown = weeks.flat();
  const total = shown.reduce((sum, cell) => sum + cell.count, 0);
  const byDay = DAYS.map((_, day) =>
    shown.filter((c) => weekday(c.date) === day).reduce((sum, c) => sum + c.count, 0),
  );
  const top = byDay.indexOf(Math.max(...byDay));

  return (
    <figure className="flex flex-col gap-3 tabular-nums">
      <div
        role="img"
        aria-label={`${fmtInt(total)} charlas en ${weeks.length} semanas.${total > 0 ? ` El día con más es el ${DAY_NAMES[top]}.` : ""}`}
        className="grid gap-1"
        style={
          {
            gridTemplateColumns: `2rem repeat(${weeks.length}, minmax(0, 1.5rem))`,
          } as CSSProperties
        }
      >
        {DAYS.map((day, row) => (
          <span
            key={day}
            className="text-body-sm self-center leading-none text-[var(--color-ink-soft)]"
            style={{ gridColumn: 1, gridRow: row + 1 }}
          >
            {row % 2 === 0 ? day : ""}
          </span>
        ))}
        {weeks.map((week, col) => (
          <WeekColumn key={week[0]?.date} week={week} col={col} previous={weeks[col - 1]} />
        ))}
      </div>
      <figcaption className="text-body-sm text-[var(--color-ink-soft)]">
        {total === 0
          ? "Todavía no hubo charlas."
          : `${fmtInt(total)} charlas en ${weeks.length} semanas. El día con más, el ${DAY_NAMES[top]}.`}
      </figcaption>
    </figure>
  );
}

function WeekColumn({ week, col, previous }: { week: Cell[]; col: number; previous?: Cell[] }) {
  const first = week[0]?.date ?? "";
  const month = first.slice(0, 7);
  const newMonth = previous !== undefined && previous[0]?.date.slice(0, 7) !== month;
  return (
    <>
      {week.map((cell) => (
        <span
          key={cell.date}
          title={`${cell.date.slice(8, 10)}/${cell.date.slice(5, 7)}: ${fmtInt(cell.count)}`}
          className="aspect-square rounded-[4px]"
          style={{
            gridColumn: col + 2,
            gridRow: weekday(cell.date) + 1,
            backgroundColor: `var(--heat-${cell.level})`,
          }}
        />
      ))}
      <span
        className="text-body-sm h-5 overflow-visible whitespace-nowrap text-[var(--color-ink-soft)]"
        style={{ gridColumn: col + 2, gridRow: 8 }}
      >
        {newMonth ? MONTH.format(utc(first)) : ""}
      </span>
    </>
  );
}
