"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { nav } from "@/content/ynara";
import { useIsDeckRoute } from "@/lib/useDeckRoute";
import { NavIndex } from "./NavIndex";
import "./SiteNav.css";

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
 * La barra de arriba: la marca, el índice (`NavIndex`) y el botón, siempre a la vista. Pasa a tinta oscura cuando hay una sección clara debajo.
 *
 * Qué sección está debajo se mira con un IntersectionObserver contra el renglón del medio
 * de la barra, sin medir en cada scroll.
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

  const [menuOpen, setMenuOpen] = useState(false);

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

  if (isDeck) return null;

  return (
    <header className="site-nav" data-light={onLight || undefined}>
      <div
        aria-hidden
        className="nav-scrim"
        style={{ background: SCRIM[tone], opacity: tone === "stone" && !scrolled ? 0 : 1 }}
      />
      <div className="nav-bar">
        <a
          href={toPart("#top")}
          className="nav-logo"
          data-away={tone === "paper" || undefined}
          aria-label="Ynara — inicio"
        >
          <YnaraLockup size={22} tone={onLight ? "light" : "dark"} />
        </a>
        <div className="nav-end">
          <button
            type="button"
            className="nav-menu"
            onClick={() => setMenuOpen(true)}
            aria-haspopup="dialog"
          >
            <i aria-hidden="true" />
            Menú
          </button>
          <a href={nav.cta.href} className="nav-app">
            {nav.cta.label}
          </a>
        </div>
      </div>
      <NavIndex open={menuOpen} onClose={() => setMenuOpen(false)} toPart={toPart} />
    </header>
  );
}
