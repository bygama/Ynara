"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useFrameActions } from "./FrameContext";

/**
 * `/buscar` con el diseño nuevo: la búsqueda es la paleta ⌘K. Un enlace viejo
 * (o `/buscar?q=…`) abre la paleta con esa búsqueda y deja la ruta en Hoy.
 */
export function PaletteRedirect({ query }: { query: string }) {
  const router = useRouter();
  const { openPalette } = useFrameActions();
  useEffect(() => {
    openPalette(query);
    router.replace("/hoy");
  }, [openPalette, query, router]);
  return null;
}
