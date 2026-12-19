"use client";

import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { nav } from "@/content/ynara";
import { cn } from "@/lib/cn";
import { reducedMotion } from "@/lib/motion";
import { useIsDeckRoute } from "@/lib/useDeckRoute";

const BAR_MIDDLE = 48; // a qué altura está el medio de la barra (px)

/** Qué hay debajo de la barra: lo dice cada sección con `data-wipe-tone`. */
type Tone = "dark" | "navy" | "stone" | "paper";

// El velo tapa lo que pasa por debajo de la barra al bajar, con el color de cada sección.
const SCRIM: Record<Tone, string> = {
  dark: "linear-gradient(to bottom, color-mix(in srgb, var(--c-void) 70%, transparent) 0%, transparent 100%)",
  stone: "linear-gradient(to bottom, var(--c-stone) 72%, transparent 100%)",
  navy: "linear-gradient(to bottom, var(--c-navy-deep) 72%, transparent 100%)",
  paper: "linear-gradient(to bottom, var(--c-paper) 72%, transparent 100%)",
};

/**
 * La barra de arriba: la marca a la izquierda, los enlaces y un botón a la derecha,
 * siempre a la vista. Pasa a tinta oscura cuando hay una sección clara debajo.
 *
 * Qué sección está debajo se mira con un IntersectionObserver contra el renglón del medio
 * de la barra, sin medir en cada scroll. Hasta 1023 px se suma un menú accesible.
 */
export function SiteNav() {
  const isDeck = useIsDeckRoute();
  const pathname = usePathname();
  // Las partes están en el inicio: desde otra página (la de error), el enlace va primero ahí.
  const toPart = (hash: string) => (pathname === "/" ? hash : `/${hash}`);
  // La portada es clara: arranca en tinta oscura, así el menú no aparece recién al medir.
  const [tone, setTone] = useState<Tone>("stone");
  const [scrolled, setScrolled] = useState(false);
  const onLight = tone === "stone" || tone === "paper";

  // --- menú mobile ---
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const firstLinkRef = useRef<HTMLAnchorElement>(null);

  // --- qué sección está debajo de la barra ---
  // La barra sigue montada al cambiar de página: con otra ruta hay que buscar las secciones de nuevo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pathname` solo dispara la búsqueda
  useEffect(() => {
    if (isDeck) return; // el nav no existe en el deck

    const panels = Array.from(document.querySelectorAll<HTMLElement>("[data-wipe-tone]"));
    if (!panels.length) {
      setTone("dark");
      return;
    }
    let io: IntersectionObserver | null = null;
    const visible = new Set<Element>();
    // En compu el final se apoya encima de las preguntas: si hay dos, manda la de más abajo.
    const pick = () => {
      const top = panels.filter((panel) => visible.has(panel)).at(-1);
      setTone(top ? (top.dataset.wipeTone as Tone) : "dark");
    };
    // Y cambia de color estando quieto, cuando se hace de día.
    const changes = new MutationObserver(pick);
    for (const panel of panels) changes.observe(panel, { attributeFilter: ["data-wipe-tone"] });
    // El margen recorta la pantalla a ese renglón, así nunca hay dos secciones a la vez;
    // se rearma al cambiar el tamaño de la ventana para que siga siendo exacto.
    const buildObserver = () => {
      io?.disconnect();
      visible.clear();
      const vh = window.innerHeight || 1;
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (e.isIntersecting) visible.add(e.target);
            else visible.delete(e.target);
          }
          pick();
        },
        { rootMargin: `${-BAR_MIDDLE}px 0px ${-(vh - BAR_MIDDLE - 1)}px 0px`, threshold: 0 },
      );
      for (const panel of panels) io.observe(panel);
    };
    buildObserver();

    let raf = 0;
    const onResize = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        buildObserver();
      });
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      if (raf) cancelAnimationFrame(raf);
      io?.disconnect();
      changes.disconnect();
    };
  }, [isDeck, pathname]);

  // La barra de scroll lleva el mismo tono (globals.css).
  useEffect(() => {
    if (isDeck) return;
    document.documentElement.dataset.tone = tone;
    return () => {
      delete document.documentElement.dataset.tone;
    };
  }, [isDeck, tone]);

  // En la portada quieta no hay nada que tapar: el velo aparece recién al bajar.
  useEffect(() => {
    if (isDeck) return;
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [isDeck]);

  // Menú mobile: Escape para cerrar + foco al abrir / devolución al cerrar.
  useEffect(() => {
    if (!menuOpen) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    // Foco al primer link del panel (fallback al panel).
    (firstLinkRef.current ?? panelRef.current)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // Devolver el foco al disparador (el botón hamburguesa).
      (toggleRef.current ?? prevFocus)?.focus();
    };
  }, [menuOpen]);

  const reduce = typeof window !== "undefined" && reducedMotion();

  if (isDeck) return null;

  return (
    // El color va acá y no en cada enlace: la regla general de los enlaces (heredar)
    // les gana a las clases, y sobre fondo claro el menú quedaba claro también.
    <header
      className="site-nav pointer-events-none fixed inset-x-0 top-0 z-50 transition-[color,opacity] duration-300"
      style={{ color: onLight ? "var(--c-ink)" : "var(--c-text-bright)" }}
    >
      <div
        aria-hidden
        // Siempre en su propia capa: si se arma recién al aparecer, se redibuja toda la barra
        // y el primer scroll pega un tirón.
        className="nav-scrim pointer-events-none absolute inset-x-0 top-0 h-28 transition-opacity duration-300 will-change-[opacity]"
        style={{
          zIndex: -1,
          background: SCRIM[tone],
          opacity: tone === "stone" && !scrolled ? 0 : 1,
        }}
      />
      <div className="flex items-baseline justify-between px-[var(--gutter)] py-[clamp(1.25rem,4vh,2.25rem)]">
        <a
          href={toPart("#top")}
          // Al final está el logo en grande: el chico le deja el lugar.
          className={cn(
            "pointer-events-auto -my-2 inline-flex py-2 transition-opacity duration-300",
            tone === "paper" && "opacity-0 focus-visible:opacity-100",
          )}
          aria-label="Ynara — inicio"
        >
          <YnaraLockup size={22} tone={onLight ? "light" : "dark"} />
        </a>

        <div className="flex items-center gap-3 md:gap-8">
          {/* Links de sección: sólo desde 1024 px — en mobile viven en el sheet. */}
          <nav aria-label="Secciones" className="hidden items-center gap-6 lg:flex xl:gap-9">
            {nav.links.map((l) => (
              <a
                key={l.href}
                href={toPart(l.href)}
                className={cn(
                  "pointer-events-auto -my-2.5 py-2.5 font-body text-base font-medium transition-colors xl:text-[1.0625rem]",
                  onLight ? "hover:!text-blue" : "hover:!text-blue-bright",
                )}
              >
                {l.label}
              </a>
            ))}
          </nav>

          {/* CTA: visible siempre (desktop y mobile). */}
          <Button
            href={nav.cta.href}
            size="md"
            variant="outline"
            className={cn(
              "pointer-events-auto xl:h-12 xl:px-6 xl:text-[1.0625rem]",
              onLight && "!border-transparent !bg-navy-deep !text-ivory hover:!bg-blue",
            )}
          >
            {nav.cta.label}
          </Button>

          {/* Hamburguesa: hasta 1023 px (lg:hidden). En desktop, marca + CTA. */}
          <button
            ref={toggleRef}
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={menuOpen ? "Cerrar menú" : "Abrir menú"}
            aria-expanded={menuOpen}
            aria-controls={menuId}
            className="pointer-events-auto inline-flex h-11 w-11 items-center justify-center rounded-[var(--r-md)] transition-colors hover:bg-white/5 lg:hidden"
          >
            {/* glifo hamburguesa / cierre — hereda color del estado onLight */}
            <span
              aria-hidden="true"
              className="relative block h-4 w-5"
              style={{ color: onLight ? "var(--c-navy)" : "var(--c-text-bright)" }}
            >
              <span
                className="absolute left-0 block h-[2px] w-5 bg-current transition-transform duration-200"
                style={{
                  top: menuOpen ? "7px" : "2px",
                  transform: menuOpen ? "rotate(45deg)" : "none",
                }}
              />
              <span
                className="absolute left-0 top-[7px] block h-[2px] w-5 bg-current transition-opacity duration-200"
                style={{ opacity: menuOpen ? 0 : 1 }}
              />
              <span
                className="absolute left-0 block h-[2px] w-5 bg-current transition-transform duration-200"
                style={{
                  top: menuOpen ? "7px" : "12px",
                  transform: menuOpen ? "rotate(-45deg)" : "none",
                }}
              />
            </span>
          </button>
        </div>
      </div>

      {/* Sheet mobile: por encima del header (z-50), sólo cuando está abierto.
          pointer-events-auto sólo al abrir; cierre con backdrop, Escape o link. */}
      {menuOpen && (
        <div className="pointer-events-auto fixed inset-0 z-[60] lg:hidden" role="presentation">
          <div
            className="absolute inset-0 bg-void/70 backdrop-blur-sm"
            style={reduce ? undefined : { animation: "ynara-nav-fade 0.2s ease both" }}
            onClick={() => setMenuOpen(false)}
            aria-hidden="true"
          />
          <div
            ref={panelRef}
            id={menuId}
            role="dialog"
            aria-modal="true"
            aria-label="Menú"
            tabIndex={-1}
            className="absolute inset-x-0 top-0 border-b border-hair bg-navy-deep px-[var(--gutter)] pb-8 pt-[clamp(1.25rem,4vh,2.25rem)] shadow-[0_24px_60px_rgba(0,0,0,0.5)]"
            style={{
              // el panel es siempre oscuro, aunque la barra esté sobre fondo claro
              color: "var(--c-text-bright)",
              animation: reduce
                ? undefined
                : "ynara-nav-slide 0.24s cubic-bezier(0.16,1,0.3,1) both",
            }}
          >
            {/* fila superior: marca + botón de cierre alineados al header */}
            <div className="mb-6 flex items-center justify-between">
              <YnaraLockup size={22} tone="dark" />
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Cerrar menú"
                className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--r-md)] text-text-bright transition-colors hover:bg-white/5"
              >
                <span aria-hidden="true" className="relative block h-4 w-5">
                  <span className="absolute left-0 top-[7px] block h-[2px] w-5 rotate-45 bg-current" />
                  <span className="absolute left-0 top-[7px] block h-[2px] w-5 -rotate-45 bg-current" />
                </span>
              </button>
            </div>

            <nav aria-label="Secciones">
              <ul className="flex flex-col">
                {nav.links.map((l, i) => (
                  <li key={l.href}>
                    <a
                      ref={i === 0 ? firstLinkRef : undefined}
                      href={toPart(l.href)}
                      onClick={() => setMenuOpen(false)}
                      className="flex items-center py-3 font-display text-xl font-medium transition-colors hover:!text-blue-bright"
                    >
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>

            <div className="mt-6">
              <Button
                href={nav.cta.href}
                size="lg"
                variant="primary"
                className="w-full"
                onClick={() => setMenuOpen(false)}
              >
                {nav.cta.label}
              </Button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
