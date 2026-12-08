"use client";

import { Icon, type IconName } from "@ynara/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isNavItemActive } from "@/components/nav-items";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { YnaraWordmark } from "@/components/ui/YnaraWordmark";
import { useNewChatMode } from "@/features/chat/autoMode";
import { NEW_CONVERSATION_ATTRIBUTE } from "@/features/chat/useConversationActions";
import { useStartChat } from "@/features/chat/useStartChat";
import { cn } from "@/lib/cn";
import { FEATURES } from "@/lib/features";
import { useSidebarStore } from "@/stores/sidebar";
import { resolveEffectiveTheme, useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";
import { SidebarRecents, useRecents } from "./SidebarRecents";
import { SidebarUseCases } from "./SidebarUseCases";
import {
  SIDEBAR_ICON_STROKE,
  SIDEBAR_ICON_STROKE_ACTIVE,
  SIDEBAR_ROW,
  SIDEBAR_ROW_ACTIVE,
  SIDEBAR_SLOT,
  sidebarLabel,
} from "./styles";
import { useIsApple, useSidebarShortcuts } from "./useSidebarShortcuts";

/** Cuánto hay que quedarse en el borde para que se abra el peek (evita abrirlo de pasada). */
const PEEK_OPEN_DELAY_MS = 150;
/** Cuánto espera el peek antes de cerrarse al salir el mouse (deja corregir el trazo). */
const PEEK_CLOSE_DELAY_MS = 150;
/** Red de seguridad si la salida no termina con `transitionend` (p. ej. pestaña oculta). */
const PEEK_EXIT_FALLBACK_MS = 300;

/**
 * Destinos de la barra lateral. Lista propia: la barra inferior móvil sigue
 * usando `NAV_ITEMS` (con Tú), y acá Tú lo cubre el perfil del pie. Avisos
 * aparece solo con su flag (no tiene backend).
 */
const SIDEBAR_ITEMS: readonly { id: string; href: string; label: string; icon: IconName }[] = [
  { id: "hoy", href: "/hoy", label: "Hoy", icon: "foco" },
  { id: "chat", href: "/chat", label: "Chat", icon: "dialogo" },
  { id: "agenda", href: "/agenda", label: "Agenda", icon: "recordatorio" },
  { id: "memoria", href: "/memoria", label: "Memoria", icon: "red" },
  { id: "avisos", href: "/avisos", label: "Avisos", icon: "aviso" },
];

function SidebarIcon({ name, active = false }: { name: IconName; active?: boolean }) {
  return (
    <span aria-hidden className={SIDEBAR_SLOT}>
      <Icon
        name={name}
        size={18}
        strokeWidth={active ? SIDEBAR_ICON_STROKE_ACTIVE : SIDEBAR_ICON_STROKE}
      />
    </span>
  );
}

/** Peek: abierto, o saliendo (la superficie se desvanece y recién ahí vuelve el riel). */
type Peek = { state: "open" | "closing"; at: string };

/**
 * Barra lateral de escritorio (`lg+`, DESIGN.md §7). Se corre atrás: va sobre
 * el lienzo, sin filete, con texto de menor contraste, y el contenido es un
 * panel apoyado encima (lo arma `AppShell`).
 *
 * De arriba abajo: nueva conversación y Buscar, los destinos, los casos de uso
 * (uno por modo: abren una conversación en ese modo), Recientes y, al pie, el
 * perfil. No hay selector de modo: el caso de uso lo reemplaza.
 *
 * Expandida mide 232 px; colapsada es un riel de 56 px con los íconos en el
 * mismo lugar (ni en x ni en y). Colapsar no anima. Colapsada, quedarse en el
 * borde izquierdo abre la barra encima del contenido, en una capa flotante, sin
 * moverlo (peek): lo único que se mueve es esa capa. Un solo `<nav>` en los tres
 * estados: el riel apaga los textos (siguen en el árbol accesible).
 */
export function SidebarNav() {
  const pathname = usePathname();
  const collapsed = useSidebarStore((s) => s.collapsed);
  const toggle = useSidebarStore((s) => s.toggle);

  // El peek guarda la ruta donde se abrió: al navegar deja de coincidir y se
  // cierra solo, sin un effect.
  const [peekState, setPeekState] = useState<Peek | null>(null);
  const peek = collapsed && peekState?.at === pathname ? peekState.state : null;
  const rail = collapsed && peek !== "open";
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useSidebarShortcuts();

  const startChat = useStartChat();
  // «Automático» si el backend lo ofrece y la persona no eligió un modo.
  const newChatMode = useNewChatMode();
  const apple = useIsApple();

  // El lockup se elige por fondo (§11.1): a color sobre marfil, mono-light en Noche.
  const dark = useThemeStore((s) => resolveEffectiveTheme(s.theme) === "dark");
  const logoVariant = dark ? "mono-light" : "color";

  const displayName = useUserStore((s) => s.displayName);
  const initial = displayName.trim().charAt(0).toUpperCase() || "Y";

  const recents = useRecents(pathname);
  // Un solo `aria-current`: si la conversación abierta está en Recientes (y se
  // ven), la marca es esa y Chat no.
  const recentIsCurrent = !rail && recents.some((r) => pathname === `/chat/${r.id}`);

  const clearTimers = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  };
  // Al desmontar, que no quede ningún timer del peek pendiente.
  useEffect(
    () => () => {
      if (openTimer.current) clearTimeout(openTimer.current);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  const openPeek = () => setPeekState({ state: "open", at: pathname });
  const startClosing = () => {
    setPeekState((p) => (p ? { ...p, state: "closing" } : p));
    closeTimer.current = setTimeout(() => setPeekState(null), PEEK_EXIT_FALLBACK_MS);
  };

  // Escape cierra el peek.
  useEffect(() => {
    if (peek !== "open") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (closeTimer.current) clearTimeout(closeTimer.current);
      setPeekState((p) => (p ? { ...p, state: "closing" } : p));
      closeTimer.current = setTimeout(() => setPeekState(null), PEEK_EXIT_FALLBACK_MS);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [peek]);

  const toggleLabel = collapsed ? "Expandir la barra lateral" : "Contraer la barra lateral";
  const onToggle = () => {
    clearTimers();
    setPeekState(null);
    toggle();
  };

  const visibleItems = SIDEBAR_ITEMS.filter((item) => item.id !== "avisos" || FEATURES.avisos);

  return (
    <div className={cn("relative hidden shrink-0 lg:block", collapsed ? "w-14" : "w-58")}>
      {/* Borde caliente: con la barra colapsada, quedarse en el borde la abre encima. */}
      {rail && peek === null ? (
        <div
          aria-hidden
          data-testid="sidebar-edge"
          className="absolute inset-y-0 left-0 z-40 w-2"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            clearTimers();
            openTimer.current = setTimeout(openPeek, PEEK_OPEN_DELAY_MS);
          }}
          onPointerLeave={clearTimers}
        />
      ) : null}

      <nav
        aria-label="Navegación principal"
        data-rail={rail ? "" : undefined}
        data-peek={peek ? "" : undefined}
        onPointerEnter={() => {
          if (peek === "open" && closeTimer.current) {
            clearTimeout(closeTimer.current);
            closeTimer.current = null;
          }
        }}
        onPointerLeave={() => {
          if (peek !== "open") return;
          clearTimers();
          closeTimer.current = setTimeout(startClosing, PEEK_CLOSE_DELAY_MS);
        }}
        className={cn(
          "group/sb absolute inset-y-0 left-0 z-30 flex flex-col px-2 py-2",
          // Mientras el peek está abierto o saliendo, el nav conserva el ancho
          // expandido: la capa se desvanece entera, sin cortarse a 56 px.
          rail && !peek ? "w-14" : "w-58",
        )}
      >
        {/* Capa del peek: flotante, como el panel del contenido. */}
        {collapsed ? (
          <div
            aria-hidden
            data-testid="sidebar-peek-surface"
            onTransitionEnd={(event) => {
              if (event.target !== event.currentTarget || event.propertyName !== "opacity") return;
              if (peek === "closing") {
                clearTimers();
                setPeekState(null);
              }
            }}
            className={cn(
              "pointer-events-none absolute inset-y-2 right-0 left-2 -z-10 rounded-[var(--radius-lg)] bg-[var(--color-bg)] elev-3",
              "transition-[opacity,transform] ease-[var(--ease-out-soft)]",
              peek === "open"
                ? "translate-x-0 opacity-100 duration-[var(--duration-base)]"
                : "-translate-x-2 opacity-0 duration-[var(--duration-fast)]",
            )}
          />
        ) : null}

        {/* Cabecera: mismo alto en los tres estados, así nada se corre en y. */}
        <div className="flex h-8 items-center justify-between gap-2 mb-4">
          {rail ? (
            // En el riel, la marca es el botón de expandir: al pasar el mouse
            // (o con foco) se cambia por el ícono del panel.
            <button
              type="button"
              onClick={onToggle}
              aria-label="Expandir la barra lateral"
              aria-keyshortcuts={apple ? "Meta+\\" : "Control+\\"}
              title={`Expandir la barra lateral (${apple ? "⌘" : "Ctrl "}\\)`}
              className={cn(SIDEBAR_ROW, "group/brand text-[var(--color-ink-soft)]")}
            >
              <span
                aria-hidden
                className={cn(
                  SIDEBAR_SLOT,
                  "group-hover/brand:hidden group-focus-visible/brand:hidden",
                )}
              >
                <YnaraMark size={20} variant={logoVariant} title="" />
              </span>
              <span className="hidden group-hover/brand:flex group-focus-visible/brand:flex">
                <SidebarIcon name="panel" />
              </span>
            </button>
          ) : (
            <>
              <Link
                href="/hoy"
                aria-label="Ynara — ir a Hoy"
                className="flex h-8 items-center rounded-[var(--radius-sm)] px-2"
              >
                <YnaraWordmark height={22} variant={logoVariant} />
              </Link>
              <button
                type="button"
                onClick={onToggle}
                aria-label={toggleLabel}
                aria-keyshortcuts={apple ? "Meta+\\" : "Control+\\"}
                title={`${toggleLabel} (${apple ? "⌘" : "Ctrl "}\\)`}
                className={cn(SIDEBAR_ROW, "text-[var(--color-ink-soft)]")}
              >
                <SidebarIcon name="panel" />
              </button>
            </>
          )}
        </div>

        <div className="flex flex-col mb-4">
          <button
            type="button"
            onClick={() => startChat(newChatMode)}
            title={rail ? "Nueva conversación" : undefined}
            {...{ [NEW_CONVERSATION_ATTRIBUTE]: "" }}
            className={cn(SIDEBAR_ROW, "text-[var(--color-ink)]")}
          >
            <SidebarIcon name="nuevo" />
            <span className={sidebarLabel}>Nueva conversación</span>
          </button>
          <Link
            href="/buscar"
            aria-current={isNavItemActive(pathname, "/buscar") ? "page" : undefined}
            aria-keyshortcuts={apple ? "Meta+K" : "Control+K"}
            title={rail ? `Buscar (${apple ? "⌘K" : "Ctrl K"})` : undefined}
            className={cn(
              SIDEBAR_ROW,
              "text-[var(--color-ink-soft)]",
              isNavItemActive(pathname, "/buscar") && SIDEBAR_ROW_ACTIVE,
            )}
          >
            <SidebarIcon name="buscar" active={isNavItemActive(pathname, "/buscar")} />
            <span className={sidebarLabel}>Buscar</span>
            <kbd
              aria-hidden
              className={cn(sidebarLabel, "ml-auto font-[inherit] text-[var(--color-ink-soft)]")}
            >
              {apple ? "⌘K" : "Ctrl K"}
            </kbd>
          </Link>
        </div>

        <div className="-mx-2 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-2 pt-1 pb-4 group-data-[rail]/sb:overflow-hidden">
          <ul className="flex flex-col">
            {visibleItems.map((item) => {
              const matches = isNavItemActive(pathname, item.href);
              const active = matches && !(item.id === "chat" && recentIsCurrent);
              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    title={rail ? item.label : undefined}
                    className={cn(
                      SIDEBAR_ROW,
                      matches ? "text-[var(--color-ink)]" : "text-[var(--color-ink-soft)]",
                      active && SIDEBAR_ROW_ACTIVE,
                    )}
                  >
                    <SidebarIcon name={item.icon} active={active} />
                    <span className={sidebarLabel}>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>

          <SidebarUseCases rail={rail} />

          <SidebarRecents recents={recents} pathname={pathname} rail={rail} />
        </div>

        <div className="flex flex-col">
          <Link
            href="/tu"
            aria-current={isNavItemActive(pathname, "/tu") ? "page" : undefined}
            title={rail ? displayName || "Vos" : undefined}
            className={cn(
              SIDEBAR_ROW,
              "text-[var(--color-ink-soft)]",
              isNavItemActive(pathname, "/tu") && SIDEBAR_ROW_ACTIVE,
            )}
          >
            <span aria-hidden className={SIDEBAR_SLOT}>
              <span className="flex size-6 items-center justify-center rounded-[var(--radius-pill)] bg-[var(--color-fill-selected)] text-body-sm font-semibold text-[var(--color-ink)]">
                {initial}
              </span>
            </span>
            <span className={cn(sidebarLabel, "truncate")}>{displayName || "Vos"}</span>
          </Link>
        </div>
      </nav>
    </div>
  );
}
