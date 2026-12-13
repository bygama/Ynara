import type { KitIconName } from "@/components/kit/KitIcon";
import { isNavItemActive } from "@/components/nav-items";

export type FrameNavItem = {
  id: "hoy" | "chat" | "agenda" | "memoria";
  href: string;
  label: string;
  icon: KitIconName;
  /** Rutas que no tienen lugar propio y cuelgan de esta sección. */
  alsoFor?: readonly string[];
};

/**
 * Las secciones del marco nuevo (DESIGN.md §7), en el orden de la barra y del
 * riel: Hoy · Chat · Agenda · Memoria. «Vos» (`/tu`) es el destino de cuenta:
 * el avatar del riel y de la cabecera, no una pestaña.
 */
export const FRAME_NAV: readonly FrameNavItem[] = [
  { id: "hoy", href: "/hoy", label: "Hoy", icon: "foco", alsoFor: ["/avisos"] },
  { id: "chat", href: "/chat", label: "Chat", icon: "dialogo" },
  { id: "agenda", href: "/agenda", label: "Agenda", icon: "agenda" },
  // `/buscar` no cuelga de Memoria: con el diseño nuevo abre la paleta y deja la ruta en Hoy.
  { id: "memoria", href: "/memoria", label: "Memoria", icon: "memoria" },
];

/** La sección personal: su nombre en pantalla y su ruta. */
export const VOS = { href: "/tu", label: "Vos" } as const;

/** La sección del marco que corresponde a la ruta, o `null` (Vos y el resto). */
export function frameSection(pathname: string): FrameNavItem | null {
  return (
    FRAME_NAV.find((item) =>
      [item.href, ...(item.alsoFor ?? [])].some((href) => isNavItemActive(pathname, href)),
    ) ?? null
  );
}

/** La columna de la barra inferior de cada sección (la 2 es el diamante). */
export const TAB_COLUMN: Record<FrameNavItem["id"], number> = {
  hoy: 0,
  chat: 1,
  agenda: 3,
  memoria: 4,
};
