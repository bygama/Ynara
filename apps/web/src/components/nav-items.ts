import type { IconName } from "@ynara/ui";

/**
 * Las 4 tabs del bottom-tab bar mobile (FRONTEND-APP-BUILD-PLAN §3.1): `Hoy /
 * Chat / Agenda / Vos`. La sección personal se llama «Vos» (DESIGN.md §14: la app
 * habla de vos); la ruta sigue siendo `/tu`. La barra lateral de escritorio arma
 * sus propios destinos en `sidebar/SidebarNav.tsx`.
 *
 * Los íconos salen del set propio (`@ynara/ui`, DESIGN.md §9), nunca emojis
 * ni flechas: `foco` es el diamante (presencia/foco del día), `dialogo` la
 * conversación, `recordatorio` el reloj de la agenda y `adaptacion` el
 * carácter adaptativo del perfil.
 */
export type NavItem = {
  id: string;
  href: string;
  label: string;
  icon: IconName;
};

export const NAV_ITEMS: readonly NavItem[] = [
  { id: "hoy", href: "/hoy", label: "Hoy", icon: "foco" },
  { id: "chat", href: "/chat", label: "Chat", icon: "dialogo" },
  { id: "agenda", href: "/agenda", label: "Agenda", icon: "recordatorio" },
  { id: "tu", href: "/tu", label: "Vos", icon: "adaptacion" },
];

/**
 * Una tab está activa si la ruta es exactamente su `href` o cuelga de él
 * (`/chat/123` activa la tab Chat, que vive dentro del shell desde A2).
 * Pura para poder testearla sin router.
 */
export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
