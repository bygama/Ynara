"use client";

import dynamic from "next/dynamic";

/**
 * Las vistas del diseño de siempre, cargadas aparte: bajan solo si el interruptor
 * `FEATURES.newDesign` está apagado y la página las dibuja. Con el diseño nuevo no
 * entran en el JS de primera carga (y con ellas GSAP, que solo usa `HeroReveal`).
 *
 * El flag no es un literal de compilación (pasa por zod en `env.ts`), así que un
 * import estático en la página metería las dos ramas en el bundle. Los `dynamic()`
 * viven en este módulo cliente y no en las páginas porque, desde un server
 * component, `next/dynamic` no separa el chunk de un componente cliente.
 */
export const HoyView = dynamic(() =>
  import("@/features/today/components/HoyView").then((m) => m.HoyView),
);
export const AgendaView = dynamic(() =>
  import("@/features/agenda/components/AgendaView").then((m) => m.AgendaView),
);
export const TuView = dynamic(() =>
  import("@/features/profile/components/TuView").then((m) => m.TuView),
);
export const ChatHome = dynamic(() =>
  import("@/features/chat/components/ChatHome").then((m) => m.ChatHome),
);
export const MemoryView = dynamic(() =>
  import("@/features/memory/components/MemoryView").then((m) => m.MemoryView),
);
export const BuscarView = dynamic(() =>
  import("@/features/memory/components/BuscarView").then((m) => m.BuscarView),
);
