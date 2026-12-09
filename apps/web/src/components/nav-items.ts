import type { IconName } from "@ynara/ui";

/**
 * Las 4 tabs del bottom-tab bar mobile (FRONTEND-APP-BUILD-PLAN §3.1): `Hoy /
 * Chat / Agenda / Vos`. La sección personal se llama «Vos» (DESIGN.md §14: la app
 * habla de vos); la ruta sigue siendo `/tu`. La barra lateral de escritorio arma
 * sus propios destinos en `sidebar/SidebarNav.tsx`.
 *
 * Los íconos salen del set propio (`@ynara/ui`, DESIGN.md §9), nunca emojis
 * ni flechas: `foco` es el diamante (presencia/foco del día), `dialogo` la
 * conversación, `recordatorio` el reloj de la agenda y `persona` la sección
 * personal (las flechas de `adaptacion` se leían como «actualizar»).
 */
export type NavItem = {
  id: string;
  href: string;
  label: string;
  icon: IconName;
  /** Pantallas que en el celular no tienen pestaña propia y cuelgan de esta. */
  alsoFor?: readonly string[];
};

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "hoy", href: "/hoy", label: "Hoy", icon: "foco" },
  { id: "chat", href: "/chat", label: "Chat", icon: "dialogo" },
  { id: "agenda", href: "/agenda", label: "Agenda", icon: "recordatorio" },
  // Memoria y Buscar se abren desde Vos (y desde los accesos de Hoy): mientras
  // no tengan pestaña propia, la barra marca Vos para que se sepa dónde se está.
  { id: "tu", href: "/tu", label: "Vos", icon: "persona", alsoFor: ["/memoria", "/buscar"] },
];

/**
 * Una tab está activa si la ruta es exactamente su `href` o cuelga de él
 * (`/chat/123` activa la tab Chat, que vive dentro del shell desde A2).
 * Pura para poder testearla sin router.
 */
export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** ¿`item` es la pestaña de la pantalla actual? Cuenta su ruta y las que cuelgan de ella. */
export function isNavItemCurrent(pathname: string, item: NavItem): boolean {
  return [item.href, ...(item.alsoFor ?? [])].some((href) => isNavItemActive(pathname, href));
}
