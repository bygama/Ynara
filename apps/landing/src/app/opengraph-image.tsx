import { ImageResponse } from "next/og";
import { LOCKUP_VIEWBOX, NAME_BODY, WORDMARK_D } from "@/components/ui/YnaraLockup";
import { BODY_D, DIAMOND } from "@/components/ui/YnaraMark";
import { site } from "@/content/ynara";

const MARFIL = "#f3f0ea";
/** Cuerpo del nombre en px: el lockup mide 140 × 1.464 de alto. */
const NAME_PX = 140;
const { x, y, w, h } = LOCKUP_VIEWBOX;

export const alt = "Ynara · Tu asistente personal con memoria";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        height: "100%",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        background: "radial-gradient(60% 55% at 50% 38%, #1a2440 0%, #0a0c12 70%)",
        color: "#f3f0ea",
        fontFamily: "sans-serif",
      }}
    >
      {/* El lockup oficial en marfil (docs/brand/logos), no el nombre en texto. */}
      <svg
        role="img"
        aria-label="Ynara"
        viewBox={`${x} ${y} ${w} ${h}`}
        width={Math.round((NAME_PX * w) / NAME_BODY)}
        height={Math.round((NAME_PX * h) / NAME_BODY)}
      >
        <rect
          fill={MARFIL}
          x={DIAMOND.x}
          y={DIAMOND.y}
          width={DIAMOND.w}
          height={DIAMOND.h}
          rx={DIAMOND.rx}
          ry={DIAMOND.rx}
          transform={DIAMOND.transform}
        />
        <path fill={MARFIL} d={BODY_D} />
        <path fill={MARFIL} d={WORDMARK_D} />
      </svg>
      {/* Clear-space de marca: un tronco de la Y (0.2835 × el cuerpo del nombre). */}
      <div style={{ display: "flex", marginTop: 40, fontSize: 30, color: "#8b9ad0" }}>
        Organiza · Recuerda · Acompaña
      </div>
      <div
        style={{
          display: "flex",
          marginTop: 40,
          fontSize: 36,
          color: "#f3f0ea",
          maxWidth: 760,
          textAlign: "center",
        }}
      >
        {site.tagline}
      </div>
    </div>,
    size,
  );
}
