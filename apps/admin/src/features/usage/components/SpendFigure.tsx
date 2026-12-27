import type { SpendT } from "../schemas";
import { fmtSpend, fmtUsd, isIncomplete } from "../summary";

type Props = { spend: SpendT };

/** El gasto como cifra grande: si es un piso, el «al menos» va chico, al lado. */
export function SpendFigure({ spend }: Props) {
  if (!isIncomplete(spend) || spend.cost_micros === 0) return fmtSpend(spend);
  return (
    <>
      <span className="text-body font-normal text-[var(--color-ink-soft)]">al menos </span>
      {fmtUsd(spend.cost_micros)}
    </>
  );
}
