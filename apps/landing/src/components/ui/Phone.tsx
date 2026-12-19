import type { CSSProperties } from "react";
import { cn } from "@/lib/cn";
import "./Phone.css";

type ScreenProps = {
  /** Captura de la app sin la barra de estado: la hora y la batería se dibujan acá. */
  screen: {
    src: string;
    srcSet: string;
    alt: string;
    /** Pedazos de la pantalla que pueden entrar de a uno, en píxeles de la app. */
    parts?: readonly { item: string; top: number; height: number }[];
  };
  sizes: string;
  time?: string;
  /**
   * `first`: la de la portada, se pide antes que nada. `ready`: las que se mueven, que tienen
   * que estar cargadas antes de verse. Las demás, cuando hacen falta.
   */
  load?: "first" | "ready";
};

/** La pantalla sola, con la hora arriba. Las medidas salen de `--k` (un píxel del celular). */
export function PhoneScreen({ screen, sizes, time = "10:40", load }: ScreenProps) {
  return (
    <div className="phone-screen">
      <div className="phone-status" aria-hidden="true">
        <span>{time}</span>
        <svg viewBox="0 0 62 16" fill="currentColor" aria-hidden="true">
          <rect x="0" y="10" width="3.4" height="5" rx="1" />
          <rect x="5" y="7" width="3.4" height="8" rx="1" />
          <rect x="10" y="4" width="3.4" height="11" rx="1" />
          <rect x="15" y="1" width="3.4" height="14" rx="1" />
          <rect
            x="31"
            y="2"
            width="25"
            height="12"
            rx="3.6"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.5"
          />
          <rect x="33" y="4" width="17" height="8" rx="2" />
          <rect x="57.5" y="6" width="2" height="4" rx="1" opacity="0.5" />
        </svg>
      </div>
      <div className="phone-app">
        {/* biome-ignore lint/performance/noImgElement: el sitio es estático y la captura ya viene en dos tamaños */}
        <img
          src={screen.src}
          srcSet={screen.srcSet}
          sizes={sizes}
          width={390}
          height={844}
          alt={screen.alt}
          loading={load ? undefined : "lazy"}
          fetchPriority={load === "first" ? "high" : undefined}
          decoding="async"
        />
        {screen.parts?.map(({ item, top, height }) => (
          <div
            key={item}
            className="phone-part"
            data-item={item}
            style={{ "--top": top, "--height": height } as CSSProperties}
            aria-hidden="true"
          >
            {/* biome-ignore lint/performance/noImgElement: es la misma captura de arriba */}
            <img src={screen.src} srcSet={screen.srcSet} sizes={sizes} alt="" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Un celular con una pantalla de la app adentro. El ancho lo pone quien lo usa con
 * `--phone-w`; el marco, las esquinas y la hora salen de esa medida.
 */
export function Phone({ className, ...screen }: ScreenProps & { className?: string }) {
  return (
    <div className={cn("phone", className)}>
      <PhoneScreen load="first" {...screen} />
    </div>
  );
}
