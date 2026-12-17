import { DM_Sans, Space_Grotesk } from "next/font/google";

export const fontDisplay = Space_Grotesk({
  subsets: ["latin"],
  // Solo 600: los títulos. Space Grotesk nunca va en texto corrido, así que no
  // hace falta otro peso. (El wordmark del lockup ya no la usa: va en trazos.)
  weight: ["600"],
  display: "swap",
  variable: "--font-display",
});

export const fontBody = DM_Sans({
  subsets: ["latin"],
  // La marca usa dos pesos: 400 y 600 (DESIGN.md §3).
  weight: ["400", "600"],
  display: "swap",
  variable: "--font-body",
});
