"use client";

import { cn } from "@/lib/cn";
import { Button } from "./Button";
import { KitIcon, type KitIconName } from "./KitIcon";

export type BannerItem = {
  id: string;
  /** Qué pasa y qué se puede hacer, en una línea. */
  text: string;
  icon?: KitIconName;
  tone?: "info" | "error";
  action?: { label: string; run: () => void };
  /** Con esto se puede cerrar. */
  onDismiss?: () => void;
};

export type BannerProps = {
  /** De la más a la menos importante. Se ve solo la primera que haya. */
  items: readonly (BannerItem | false | null | undefined)[];
  className?: string;
};

/**
 * Una franja con algo que dura (sin conexión, la memoria en pausa, el límite del día). Va
 * montada siempre, una sola por pantalla: así el lector de pantalla oye cuando aparece.
 */
export function Banner({ items, className }: BannerProps) {
  const item = items.find((i) => i) || null;
  return (
    <div
      className={item ? cn("y-banner", item.tone === "error" && "is-error", className) : "sr-only"}
    >
      {item ? <KitIcon name={item.icon ?? "aviso"} size={18} /> : null}
      <p role="status">{item ? item.text : ""}</p>
      {item?.action ? (
        <Button size="sm" onClick={item.action.run}>
          {item.action.label}
        </Button>
      ) : null}
      {item?.onDismiss ? (
        <button
          type="button"
          className="y-icon-btn"
          aria-label="Cerrar el aviso"
          onClick={item.onDismiss}
        >
          <KitIcon name="cerrar" size={18} />
        </button>
      ) : null}
    </div>
  );
}
