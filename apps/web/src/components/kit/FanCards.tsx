import type { CSSProperties } from "react";
import { cn } from "@/lib/cn";
import { KitIcon, type KitIconName } from "./KitIcon";
import { Tooltip } from "./Tooltip";

export type FanCard = {
  id: string;
  title: string;
  sub?: string;
  onClick?: () => void;
};

type Props = {
  title: string;
  /** El botón circular del panel (por ejemplo, «Nueva charla»). */
  action?: { label: string; icon?: KitIconName; onClick: () => void };
  /** Hasta 4; la primera queda adelante. */
  cards: readonly FanCard[];
  className?: string;
};

/**
 * Cartas en abanico (demo `ui.js → fanCards`), con un botón circular. La forma
 * sale del alto que le dan (container query sobre `.y-fan-host`): con poco alto
 * es una lista legible, con alto medio un abanico y con mucho, un escalón donde
 * cada carta muestra su título. Las de atrás llevan el tinte del modo.
 */
export function FanCards({ title, action, cards, className }: Props) {
  const list = cards.slice(0, 4);
  return (
    <div className={cn("y-fan-host", className)}>
      <section className="y-fan" aria-label={title}>
        <div className="y-fan-head">
          <h2 className="y-fan-title">{title}</h2>
          {action ? (
            <Tooltip text={action.label}>
              <button
                type="button"
                className="y-fan-act"
                aria-label={action.label}
                onClick={action.onClick}
              >
                <KitIcon name={action.icon ?? "nuevo"} size={18} />
              </button>
            </Tooltip>
          ) : null}
        </div>
        <div className="y-fan-cards" style={{ "--n": list.length } as CSSProperties}>
          {/* Orden natural: la primera va adelante (y primera para el teclado y el
              lector); el apilado lo hace el z-index de kit.css. */}
          {list.map((card, k) => (
            <button
              key={card.id}
              type="button"
              className={cn("y-fcard", k > 0 && "is-back")}
              style={{ "--k": k } as CSSProperties}
              onClick={card.onClick}
            >
              <span className="y-fcard-title">{card.title}</span>
              {card.sub ? <span className="y-fcard-sub">{card.sub}</span> : null}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
