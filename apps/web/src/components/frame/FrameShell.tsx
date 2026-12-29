"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Banner } from "@/components/kit/Banner";
import { KitIcon } from "@/components/kit/KitIcon";
import { ToastProvider } from "@/components/kit/ToastStack";
import { Tooltip } from "@/components/kit/Tooltip";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { useIsApple } from "@/components/sidebar/useSidebarShortcuts";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { YnaraWordmarkThemed } from "@/components/ui/YnaraWordmarkThemed";
import { VoiceHost } from "@/features/voice/VoiceHost";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useOnline } from "@/hooks/useOnline";
import { useSmoothScroll } from "@/hooks/useSmoothScroll";
import { cn } from "@/lib/cn";
import { useUserStore } from "@/stores/user";
import { CommandPalette } from "./CommandPalette";
import { DefaultCorner, DefaultFan, DefaultStack, hasDefaultCorner } from "./DefaultSlots";
import {
  type FrameActions,
  FrameActionsContext,
  type FrameSlots,
  FrameSlotsContext,
  type SlotClaim,
  type SlotName,
} from "./FrameContext";
import { GlobalField, type GlobalFieldHandle } from "./GlobalField";
import { FRAME_NAV, frameSection, TAB_COLUMN, VOS } from "./nav";
import "./frame.css";
import { RailTip } from "./RailActions";
import { usePaletteShortcut } from "./usePaletteShortcut";

type Claims = Record<SlotName, { content: number; empty: number }>;
const NO_CLAIMS: Claims = {
  corner: { content: 0, empty: 0 },
  stack: { content: 0, empty: 0 },
  fan: { content: 0, empty: 0 },
  rail: { content: 0, empty: 0 },
};

/** El mordisco de la muesca: una sola curva suave, del color del canal. */
const BITE =
  "M-20 -56 C-20 -42 -19 -32 -8 -32 A33 33 0 1 1 -8 32 C-19 32 -20 42 -20 56 L-34 56 L-34 -56 Z";

/**
 * El marco del diseño nuevo (`FEATURES.newDesign`; apagado manda `AppShell`).
 *
 *  - **Móvil (< 900 px):** cabecera de vidrio (marca, buscar, avatar de Vos),
 *    el panel con el `<main>` que scrollea y la barra inferior flotante con Hoy,
 *    Chat, el diamante (abre la voz), Agenda y Memoria.
 *  - **Marco (≥ 900 px):** riel (insignia, píldora de secciones, buscar y el
 *    avatar de Vos al pie), el panel principal con la muesca que sigue a la
 *    sección (el diamante abre la voz), el campo global abajo a la izquierda y
 *    el rincón abajo a la derecha. Debajo de la píldora, los accesos de la
 *    sección (`RailActions`), si la pantalla los pide.
 *  - **Columna derecha (≥ 1320 px):** búsqueda (⌘K), pila y abanico.
 *
 * Contrato con las pantallas de siempre: un solo `<main id="contenido">`, que es
 * el contenedor de scroll (Lenis), y el skip-link primero. Ningún ancestro del
 * `<main>` lleva `transform`, así los avisos `fixed` de adentro no se corren
 * (el achicado de atrás de una hoja usa `scale` en el panel, solo con la hoja
 * abierta). Las pantallas llenan los huecos con `FrameSlot` y disparan voz,
 * paleta y modo con `useFrameActions`.
 */
export function FrameShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  const section = frameSection(pathname);
  const isChat = section?.id === "chat";
  const isVos = pathname === VOS.href || pathname.startsWith(`${VOS.href}/`);
  const activeMode = useActiveMode();
  const displayName = useUserStore((s) => s.displayName);
  const initial = displayName.trim().charAt(0).toUpperCase();
  const apple = useIsApple();
  // En el chat ya lo dice el compositor, al lado de lo que se escribe.
  const offline = !useOnline() && !isChat;

  const mainRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const railNavRef = useRef<HTMLElement>(null);
  const meRef = useRef<HTMLAnchorElement>(null);
  const cornerInRef = useRef<HTMLDivElement>(null);
  const notchBtnRef = useRef<HTMLButtonElement>(null);
  const askBtnRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<GlobalFieldHandle>(null);
  useSmoothScroll(mainRef);

  // ── Acciones del marco ──
  const [voice, setVoice] = useState<{ open: boolean; origin: HTMLElement | null }>({
    open: false,
    origin: null,
  });
  const [palette, setPalette] = useState<{ open: boolean; query: string; seq: number }>({
    open: false,
    query: "",
    seq: 0,
  });
  const openVoice = useCallback((origin?: HTMLElement | null) => {
    const fallback =
      notchBtnRef.current?.offsetParent != null ? notchBtnRef.current : askBtnRef.current;
    setVoice({ open: true, origin: origin ?? fallback ?? null });
  }, []);
  const closeVoice = useCallback(() => setVoice((v) => ({ ...v, open: false })), []);
  const openPalette = useCallback(
    (query = "") => setPalette((p) => ({ open: true, query, seq: p.seq + 1 })),
    [],
  );
  const closePalette = useCallback(() => setPalette((p) => ({ ...p, open: false })), []);
  const actions = useMemo<FrameActions>(
    () => ({
      openVoice,
      openPalette,
      openModePicker: () => fieldRef.current?.open(),
      fillField: (text: string) => fieldRef.current?.fill(text),
    }),
    [openVoice, openPalette],
  );
  usePaletteShortcut(() => openPalette());

  // ── Huecos ──
  const [targets, setTargets] = useState<Record<SlotName, HTMLElement | null>>({
    corner: null,
    stack: null,
    fan: null,
    rail: null,
  });
  const [claims, setClaims] = useState<Claims>(NO_CLAIMS);
  const claim = useCallback((name: SlotName, kind: SlotClaim) => {
    setClaims((c) => ({ ...c, [name]: { ...c[name], [kind]: c[name][kind] + 1 } }));
    return () =>
      setClaims((c) => ({ ...c, [name]: { ...c[name], [kind]: Math.max(0, c[name][kind] - 1) } }));
  }, []);
  const slots = useMemo<FrameSlots>(() => ({ targets, claim }), [targets, claim]);
  const cornerTarget = useCallback(
    (el: HTMLDivElement | null) => setTargets((t) => (t.corner === el ? t : { ...t, corner: el })),
    [],
  );
  const stackTarget = useCallback(
    (el: HTMLDivElement | null) => setTargets((t) => (t.stack === el ? t : { ...t, stack: el })),
    [],
  );
  const fanTarget = useCallback(
    (el: HTMLDivElement | null) => setTargets((t) => (t.fan === el ? t : { ...t, fan: el })),
    [],
  );
  const railTarget = useCallback(
    (el: HTMLDivElement | null) => setTargets((t) => (t.rail === el ? t : { ...t, rail: el })),
    [],
  );
  const show = (name: SlotName, byDefault: boolean) => {
    const c = claims[name];
    if (c.content > 0) return "content" as const;
    if (c.empty > 0) return "none" as const;
    return byDefault ? ("default" as const) : ("none" as const);
  };
  const corner = show("corner", hasDefaultCorner(section?.id ?? null));
  const stack = show("stack", true);
  const fan = show("fan", true);
  // Los accesos del riel no tienen ejemplo: sin pantalla que los pida, no hay grupo.
  const railActs = show("rail", false);

  // ── El modo tiñe todo: `<html data-mode>` mueve `--mode` y `--tint`. ──
  useEffect(() => {
    document.documentElement.dataset.mode = activeMode;
  }, [activeMode]);
  useEffect(
    () => () => {
      delete document.documentElement.dataset.mode;
    },
    [],
  );

  // ── El rincón mide lo que trae: su alto real va a `--corner-h`. ──
  useEffect(() => {
    const inner = cornerInRef.current;
    const panel = panelRef.current;
    if (!inner || !panel || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const h = inner.offsetHeight;
      if (h) panel.style.setProperty("--corner-h", `${h}px`);
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  // ── Marcadores (riel y barra) y la muesca a la altura de la sección. ──
  const [ready, setReady] = useState(false);
  const place = useCallback(() => {
    const frame = frameRef.current;
    const panel = panelRef.current;
    const railNav = railNavRef.current;
    if (!frame || !panel || !railNav) return;
    const active =
      railNav.querySelector<HTMLElement>('a[aria-current="page"]') ??
      (isVos ? meRef.current : null);
    const link = railNav.querySelector<HTMLElement>('a[aria-current="page"]');
    railNav.style.setProperty("--o", link ? "1" : "0");
    if (link) railNav.style.setProperty("--y", `${link.offsetTop}px`);
    const f = frame.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    if (!p.height) return;
    const r = (active ?? railNav.querySelector<HTMLElement>("a"))?.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(frame).getPropertyValue("--panel-r")) || 28;
    const dock = panel.querySelector<HTMLElement>(".y-dock");
    const floor =
      dock && getComputedStyle(dock).display !== "none"
        ? dock.getBoundingClientRect().top - 40
        : p.bottom - radius - 30;
    const target = r ? r.top + r.height / 2 : p.top + radius + 30;
    const y = Math.max(p.top + radius + 30, Math.min(p.bottom - radius - 30, floor, target));
    frame.style.setProperty("--notch-x", `${Math.round(p.left - f.left)}px`);
    frame.style.setProperty("--notch-y", `${Math.round(y - f.top)}px`);
  }, [isVos]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: se reubica al cambiar de ruta (`pathname`), aunque `place` no lo lea.
  useLayoutEffect(() => {
    place();
  }, [place, pathname]);

  useEffect(() => {
    // Sin deslizar en la primera ubicación: el resorte es para los cambios.
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    let pending = 0;
    const onResize = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(place);
    };
    window.addEventListener("resize", onResize);
    document.fonts?.ready.then(place).catch(() => {});
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(pending);
      window.removeEventListener("resize", onResize);
    };
  }, [place]);

  const tabColumn = section ? TAB_COLUMN[section.id] : null;

  return (
    <FrameActionsContext.Provider value={actions}>
      <FrameSlotsContext.Provider value={slots}>
        <ToastProvider>
          <div className="y-app">
            <a href="#contenido" className="y-skip">
              Saltar al contenido
            </a>
            <div ref={frameRef} className={cn("y-frame", ready && "is-ready")}>
              {/* ── Riel (≥ 900 px) ── */}
              <aside className="y-rail" aria-label="Secciones">
                <Link href="/hoy" className="y-badge" aria-label="Ynara, ir a Hoy">
                  <YnaraMark variant="mono-light" size={30} />
                </Link>
                <nav
                  ref={railNavRef}
                  aria-label="Principal"
                  className={cn("y-rail-nav", ready && "is-ready")}
                >
                  <i className="y-rail-ind" aria-hidden />
                  {FRAME_NAV.map((item) => (
                    <Link
                      key={item.id}
                      href={item.href}
                      aria-label={item.label}
                      aria-current={section?.id === item.id ? "page" : undefined}
                    >
                      <KitIcon name={item.icon} size={22} />
                      <RailTip>{item.label}</RailTip>
                    </Link>
                  ))}
                  <button
                    type="button"
                    className="y-rail-find"
                    aria-label={`Buscar (${apple ? "⌘" : "Ctrl"} K)`}
                    onClick={() => openPalette()}
                  >
                    <KitIcon name="buscar" size={22} />
                    <RailTip>Buscar</RailTip>
                  </button>
                </nav>
                {/* Los accesos de la sección (`RailActions`): fuera de la píldora, así el
                    marcador y la muesca no se corren cuando llegan. */}
                {/* biome-ignore lint/a11y/useSemanticElements: un grupo de botones del riel; un <fieldset> pediría leyenda visible. */}
                <div
                  className="y-rail-acts"
                  role="group"
                  aria-label={section ? `Acciones de ${section.label}` : "Acciones"}
                  data-empty={railActs === "none" || undefined}
                >
                  <div ref={railTarget} className="contents" />
                </div>
                <Link
                  ref={meRef}
                  href={VOS.href}
                  className="y-avatar y-rail-me"
                  aria-label="Vos: cuenta y ajustes"
                  aria-current={isVos ? "page" : undefined}
                >
                  {initial || <KitIcon name="persona" size={20} />}
                  <RailTip>Vos</RailTip>
                </Link>
              </aside>

              {/* ── Cabecera móvil (< 900 px) ── */}
              <header className="y-top">
                <Link href="/hoy" className="y-brand" aria-label="Ynara, ir a Hoy">
                  <YnaraWordmarkThemed height={23} />
                </Link>
                <div className="y-top-end">
                  <button
                    type="button"
                    className="y-icon-btn"
                    aria-label="Buscar y atajos"
                    onClick={() => openPalette()}
                  >
                    <KitIcon name="buscar" />
                  </button>
                  <Link
                    href={VOS.href}
                    className="y-avatar"
                    aria-label={VOS.label}
                    aria-current={isVos ? "page" : undefined}
                  >
                    {initial || <KitIcon name="persona" size={18} />}
                  </Link>
                </div>
              </header>

              {/* ── Panel principal ── */}
              <div
                ref={panelRef}
                className={cn("y-panel", corner !== "none" && "has-corner")}
                data-route={section?.id ?? (isVos ? "vos" : "otra")}
              >
                <main
                  ref={mainRef}
                  id="contenido"
                  tabIndex={-1}
                  className={cn("y-main", offline && "has-offline-note")}
                >
                  {children}
                </main>
                <Banner
                  className="y-offline"
                  items={[
                    offline && { id: "offline", text: "Sin conexión. Ves lo último que traje." },
                  ]}
                />
                <i className="y-fade-floor y-panel-floor" aria-hidden />
                {isChat ? null : <GlobalField ref={fieldRef} />}
                <div className="y-corner">
                  <div ref={cornerInRef} className="y-corner-in">
                    <div ref={cornerTarget} className="contents" />
                    {corner === "default" ? <DefaultCorner /> : null}
                  </div>
                </div>
              </div>

              {/* ── La muesca (≥ 900 px): el diamante de Ynara, abre la voz. ── */}
              <div className="y-notch">
                <svg className="y-notch-bite" viewBox="-34 -56 70 112" aria-hidden="true">
                  <path d={BITE} />
                </svg>
                <Tooltip text="Hablar con Ynara">
                  <button
                    ref={notchBtnRef}
                    type="button"
                    className="y-notch-btn"
                    aria-label="Hablar con Ynara"
                    onClick={(event) => openVoice(event.currentTarget)}
                  >
                    <YnaraDiamond size={40} />
                  </button>
                </Tooltip>
              </div>

              {/* ── Columna derecha (≥ 1320 px) ── */}
              <aside className="y-side" aria-label="Atajos">
                <button type="button" className="y-side-find" onClick={() => openPalette()}>
                  <KitIcon name="buscar" size={18} />
                  <span>Buscar…</span>
                  <kbd className="y-kbd">{apple ? "⌘ K" : "Ctrl K"}</kbd>
                </button>
                <div className="y-stack-slot" data-empty={stack === "none" || undefined}>
                  <div ref={stackTarget} className="contents" />
                  {stack === "default" ? <DefaultStack /> : null}
                </div>
                <div className="y-fan-slot" data-empty={fan === "none" || undefined}>
                  <div ref={fanTarget} className="contents" />
                  {fan === "default" ? <DefaultFan section={section?.id ?? null} /> : null}
                </div>
              </aside>
            </div>

            {/* ── Barra inferior móvil (< 900 px) ── */}
            <div className="y-bar">
              <nav
                aria-label="Principal"
                className={cn("y-tabbar", ready && "is-ready", tabColumn === null && "is-off")}
                style={{ "--tab": tabColumn ?? 0 } as CSSProperties}
              >
                <i className="y-tab-ind" aria-hidden />
                {FRAME_NAV.slice(0, 2).map((item) => (
                  <TabLink key={item.id} item={item} current={section?.id === item.id} />
                ))}
                <button
                  ref={askBtnRef}
                  type="button"
                  className="y-ask"
                  aria-label="Hablar con Ynara"
                  onClick={(event) => openVoice(event.currentTarget)}
                >
                  <YnaraDiamond size={38} />
                </button>
                {FRAME_NAV.slice(2).map((item) => (
                  <TabLink key={item.id} item={item} current={section?.id === item.id} />
                ))}
              </nav>
            </div>
          </div>

          <CommandPalette
            open={palette.open}
            initialQuery={palette.query}
            requestKey={palette.seq}
            onClose={closePalette}
            onVoice={() => openVoice()}
          />
          <VoiceHost open={voice.open} onClose={closeVoice} origin={voice.origin} />
        </ToastProvider>
      </FrameSlotsContext.Provider>
    </FrameActionsContext.Provider>
  );
}

function TabLink({ item, current }: { item: (typeof FRAME_NAV)[number]; current: boolean }) {
  return (
    <Link href={item.href} aria-current={current ? "page" : undefined}>
      <KitIcon name={item.icon} size={22} />
      <span>{item.label}</span>
    </Link>
  );
}
