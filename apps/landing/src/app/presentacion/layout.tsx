import type { Metadata } from "next";
import { fontMarker } from "@/components/journey/hero-fonts";

export const metadata: Metadata = {
  title: "Presentación",
  description: "Presentación institucional de lanzamiento de Ynara.",
  // Pitch interno: no indexar.
  robots: { index: false, follow: false },
  alternates: { canonical: "/presentacion" },
};

/** La letra de fibrón de las notas de la mesa (las mismas de la portada de la landing). */
export default function PresentacionLayout({ children }: { children: React.ReactNode }) {
  return <div className={fontMarker.variable}>{children}</div>;
}
