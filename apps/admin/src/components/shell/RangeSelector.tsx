"use client";

import { ChipGroup } from "@/components/ui/ChipGroup";
import { RANGE_LABEL } from "@/lib/time";
import { RANGE_IDS, useRangeStore } from "@/stores/range";

const OPTIONS = RANGE_IDS.map((id) => ({ value: id, label: RANGE_LABEL[id] }));

/** El período compartido por Inicio, Personas, Memoria y el Registro. */
export function RangeSelector() {
  const range = useRangeStore((s) => s.range);
  const setRange = useRangeStore((s) => s.setRange);
  return (
    <ChipGroup
      ariaLabel="Período"
      options={OPTIONS}
      value={range}
      onChange={setRange}
      className="shrink-0"
    />
  );
}
