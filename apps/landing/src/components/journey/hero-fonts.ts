import { Archivo_Black, Caveat, Covered_By_Your_Grace, IBM_Plex_Mono } from "next/font/google";

// Las letras de los papeles de la portada. Están aparte de app/fonts.ts para que las baje
// solo el inicio.

/** Fibrón grueso: las notas pegadas. */
export const fontMarker = Covered_By_Your_Grace({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
  variable: "--font-marker",
});

/** Birome: lo que alguien anota a mano en una tarjeta. */
export const fontPen = Caveat({
  subsets: ["latin"],
  weight: "700",
  display: "swap",
  variable: "--font-pen",
});

/** Letra gorda de afiche. */
export const fontPoster = Archivo_Black({
  subsets: ["latin"],
  weight: "400",
  display: "swap",
  variable: "--font-poster",
});

/** Impresora de facturas. */
export const fontPrinted = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "600"],
  display: "swap",
  variable: "--font-printed",
});
