import type { ReactNode } from "react";
import type { SectionTab } from "./nav-items";
import { RangeSelector } from "./RangeSelector";
import { SectionTabs } from "./SectionTabs";

type Props = {
  title: ReactNode;
  /** Una frase que dice qué se ve acá. */
  lead?: ReactNode;
  tabs?: readonly SectionTab[];
  /** Solo en las pantallas donde el período cambia algo. */
  range?: boolean;
};

/** Encabezado de pantalla: título, una frase, el período si aplica y las pestañas. */
export function PageHeader({ title, lead, tabs, range = false }: Props) {
  return (
    <header className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 desk:flex-row desk:items-start desk:justify-between desk:gap-6">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="text-display text-balance text-[var(--color-ink-deep)]">{title}</h1>
          {lead ? (
            <p className="text-body-sm max-w-[var(--measure-prose)] text-[var(--color-ink-soft)]">
              {lead}
            </p>
          ) : null}
        </div>
        {range ? <RangeSelector /> : null}
      </div>
      {tabs ? <SectionTabs tabs={tabs} /> : null}
    </header>
  );
}
