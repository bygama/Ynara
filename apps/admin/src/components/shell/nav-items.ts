import type { IconName } from "@ynara/ui";

/**
 * Las cinco secciones del panel. Cada una responde una pregunta: cómo está todo
 * (Inicio), quién la usa (Personas), cuánto cuesta (Gasto), qué recuerda (Memoria) y si
 * lo de atrás anda (Sistema). Las que tienen más de una pantalla las muestran como
 * pestañas dentro del panel (`SectionTabs`), no en el menú.
 */
export type NavItem = { href: string; label: string; icon: IconName };

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Inicio", icon: "foco" },
  { href: "/personas", label: "Personas", icon: "persona" },
  { href: "/gasto", label: "Gasto", icon: "nota" },
  { href: "/memoria", label: "Memoria", icon: "memoria" },
  { href: "/sistema", label: "Sistema", icon: "conexion" },
];

export type SectionTab = { href: string; label: string };

export const PEOPLE_TABS: readonly SectionTab[] = [
  { href: "/personas", label: "Quiénes son" },
  { href: "/personas/modos", label: "Para qué la usan" },
  { href: "/personas/invitaciones", label: "Invitaciones" },
];

export const SYSTEM_TABS: readonly SectionTab[] = [
  { href: "/sistema", label: "Estado" },
  { href: "/sistema/registro", label: "Registro" },
  { href: "/sistema/probar", label: "Probar la IA" },
];

/**
 * Una sección está activa en su ruta y en las que cuelgan de ella. "/" es prefijo de
 * todas: solo matchea exacta.
 */
export function isNavItemActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
