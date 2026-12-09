import type { CSSProperties } from "react";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";

/**
 * `YnaraOrb` — la presencia viva de Ynara (DESIGN.md §2, §8): el atributo
 * *Presencia* hecho componente. Dos anillos + diamante central con un latido
 * lento y único (el core, 4.2s). Con `thinking` el latido se acelera (1.5s) —
 * "Ynara está pensando".
 *
 * Port de `YnaraOrb` del prototipo (§15), con el acento resuelto por tokens:
 * el color sale de la marca del modo (`--mode-*-mark`) vía `color-mix`, así el orbe
 * se tiñe con el modo activo y sobrevive a cambios de paleta sin tocar JS.
 *
 * **Glow.** El glow ambiental es un gradiente radial del color del modo que
 * se funde a transparente, así toma la superficie que tenga detrás (panel,
 * card u hoja) sin dejar un disco de otro color. El nivel se regula con
 * `glow`: `quiet` (default, typing y cards), `ambient` (showcases como el
 * Paywall), `halo` (la cabecera de Hoy y de una conversación: una luz suave del
 * modo activo detrás del diamante, que termina antes del texto vecino) o
 * `none`. §2.5 lista los portadores legítimos de gradiente (el fondo vivo, el
 * logo y el halo del diamante) y el guard anti-gradiente allowlistea este
 * archivo. Decorativo puro: `aria-hidden` — el estado "pensando" lo anuncia el
 * contexto (p. ej. el indicador del chat), no el orbe.
 */

type GlowLevel = "halo" | "ambient" | "quiet" | "none";

/** Receta del glow por nivel: `mix` = cuánto acento hay en el centro (el
 *  resto es transparente; el halo lo toma del token `--halo-mix`, que sube en
 *  Noche), `inset` = cuánto se derrama (fracción del tamaño), `hold` = hasta
 *  dónde se sostiene el color, y `stop` = dónde se apaga, en % del radio
 *  (`closest-side`: 100 es el borde, así el fundido nunca se corta contra el
 *  contorno). */
const GLOW: Record<
  Exclude<GlowLevel, "none">,
  { mix: string; inset: number; hold: number; stop: number }
> = {
  // El halo no pasa el aire que separa al diamante de su texto (16 px en Hoy
  // con 56, 8 en la cabecera con 34): el texto va sobre el plano (DESIGN.md §2.7).
  // Se sostiene hasta cerca del anillo y se funde en el aire que queda.
  halo: { mix: "var(--halo-mix)", inset: 0.22, hold: 60, stop: 100 },
  ambient: { mix: "34%", inset: 0.2, hold: 0, stop: 70 },
  quiet: { mix: "20%", inset: 0.1, hold: 0, stop: 62 },
};

type Props = {
  /** Diámetro en px. */
  size?: number;
  /** Modo que tiñe el orbe. Default: el azul de marca. */
  modeId?: ModeId | null;
  /** Latido acelerado: Ynara procesando. */
  thinking?: boolean;
  /**
   * Latido en pausa, donde esté: otra cosa en pantalla ya dice que Ynara
   * trabaja (la cabecera del turno) y solo una se mueve. Pausar (no quitar la
   * animación) evita que el diamante salte a su tamaño de reposo.
   */
  paused?: boolean;
  /** Intensidad del glow ambiental. Default: `quiet`. */
  glow?: GlowLevel;
  className?: string;
};

export function YnaraOrb({
  size = 44,
  modeId = null,
  thinking = false,
  paused = false,
  glow = "quiet",
  className,
}: Props) {
  // La marca del modo (no el tint): en Noche viene aclarada, así anillos,
  // diamante y glow se siguen viendo sobre las superficies oscuras.
  const accent = modeId ? MODE_BY_ID[modeId].markVar : "var(--color-azul)";
  const mix = (pct: number) => `color-mix(in srgb, ${accent} ${pct}%, transparent)`;
  const g = glow === "none" ? null : GLOW[glow];

  return (
    <div
      aria-hidden
      className={cn("relative shrink-0", className)}
      // `--orb-beat` controla la duración del latido del core (el hijo la
      // hereda). Va por var y no por un selector descendente para no ganarle
      // en specificity a la cascada global de reduced-motion.
      style={
        { width: size, height: size, "--orb-beat": thinking ? "1500ms" : "4200ms" } as CSSProperties
      }
    >
      {/* Glow: luz del modo que se funde a transparente detrás del diamante. */}
      {g ? (
        <div
          // El halo va detrás del contenido en flujo (`-z-10`), dentro del
          // contexto `isolate` de la pantalla, y no llega al texto vecino.
          className={cn(
            "pointer-events-none absolute rounded-[var(--radius-pill)]",
            glow === "halo" && "-z-10",
          )}
          style={{
            inset: -size * g.inset,
            background: `radial-gradient(closest-side, color-mix(in srgb, ${accent} ${g.mix}, transparent) ${g.hold}%, transparent ${g.stop}%)`,
          }}
        />
      ) : null}
      {/* Anillo exterior (estático) */}
      <div
        className="absolute inset-0 rounded-[var(--radius-pill)]"
        style={{ border: `1.5px solid ${mix(50)}` }}
      />
      {/* Anillo medio (estático) */}
      <div
        className="absolute rounded-[var(--radius-pill)]"
        style={{ inset: size * 0.16, border: `1px solid ${mix(50)}` }}
      />
      {/* Diamante central — el único elemento que late. */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div
          className="anim-orb-core rotate-45"
          style={{
            width: size * 0.3,
            height: size * 0.3,
            borderRadius: size * 0.06,
            backgroundColor: mix(90),
            boxShadow: `0 0 ${size * 0.28}px ${mix(40)}`,
            animationPlayState: paused ? "paused" : undefined,
          }}
        />
      </div>
    </div>
  );
}
