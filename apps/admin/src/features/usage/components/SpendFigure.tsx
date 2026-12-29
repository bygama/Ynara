import type { SpendT } from "../schemas";
import { fmtSpend, fmtUsd } from "../summary";

/** Si el gasto es un piso, el «al menos» va chico al lado de la cifra. */
export function SpendFigure({ spend }: { spend: SpendT }) {
  const text = fmtSpend(spend);
  if (!text.startsWith("al menos ")) return text;
  return (
    <>
      <span className="text-body font-normal text-[var(--color-ink-soft)]">al menos </span>
      {fmtUsd(spend.cost_micros)}
    </>
  );
}
