"use client";

import Lenis from "lenis";
import { useEffect } from "react";
import { gsap, reducedMotion, refreshTriggers, registerGsap, ScrollTrigger } from "@/lib/motion";
import { useIsDeckRoute } from "@/lib/useDeckRoute";

declare global {
  interface Window {
    __lenis?: Lenis;
    /** La persona ya bajó, tocó o usó el teclado: lo anota `layout.tsx`. */
    __moved?: boolean;
  }
}

/** Llegar a una parte también es llegar con el teclado y con la dirección: así se puede seguir
 *  desde ahí, volver atrás o compartirla. */
const arrive = (target: HTMLElement) => {
  if (target.id !== "top") {
    if (window.location.hash.slice(1) !== target.id) {
      window.history.pushState(window.history.state, "", `#${target.id}`);
    }
  } else if (window.location.hash) {
    const { pathname, search } = window.location;
    window.history.pushState(window.history.state, "", pathname + search);
  }
  if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
};

/** Dónde quedó en la ventana la parte de la dirección al irse o recargar: «#precio -340». */
const PLACE = "ynara-lugar";
const backAt = (hash: string) => {
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (!hash || !entry || entry.type === "navigate") return 0;
  try {
    const [name, top] = (sessionStorage.getItem(PLACE) ?? "").split(" ");
    return name === hash ? Number(top) || 0 : 0;
  } catch {
    return 0;
  }
};

/**
 * Smooth scroll Lenis sincronizado con GSAP ScrollTrigger.
 *
 * Solo con rueda o trackpad. En pantallas táctiles no suaviza nada y encima escucha el dedo
 * de un modo que obliga al navegador a esperarlo: ahí el scroll queda como viene, y de acá
 * se usan nada más que los enlaces.
 */
export default function SmoothScroll() {
  const isDeck = useIsDeckRoute();
  useEffect(() => {
    if (isDeck) return; // el deck navega por teclado: nada de smooth-scroll
    if (reducedMotion()) return;

    if (window.matchMedia("(hover: none) and (pointer: coarse)").matches) {
      document.fonts?.ready?.then(refreshTriggers).catch(() => {});
      const onTap = (e: MouseEvent) => {
        const link = (e.target as HTMLElement | null)?.closest?.('a[href^="#"]');
        const id = link?.getAttribute("href")?.slice(1);
        const target = id ? document.getElementById(id) : null;
        if (!target || e.defaultPrevented) return;
        e.preventDefault();
        arrive(target);
        target.scrollIntoView({ behavior: "smooth" });
      };
      document.addEventListener("click", onTap);
      return () => document.removeEventListener("click", onTap);
    }
    registerGsap();

    const lenis = new Lenis({
      // Más corto (1.1 → 0.9): el smooth-scroll responde más rápido al gesto y
      // pelea menos con el scroll nativo del recién llegado (doble pin + wheel).
      duration: 0.9,
      easing: (t) => Math.min(1, 1.001 - 2 ** (-10 * t)),
      smoothWheel: true,
      touchMultiplier: 1.4,
    });
    window.__lenis = lenis;

    lenis.on("scroll", ScrollTrigger.update);

    const raf = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(raf);
    gsap.ticker.lagSmoothing(0);
    document.documentElement.classList.add("lenis");

    // COORDINACIÓN: re-medir TODOS los ScrollTriggers (reveals, el pin
    // horizontal y el endY del campo) contra el layout FINAL — después de que
    // las fuentes ajustan las alturas del texto y el canvas montó. Sin esto las
    // posiciones se calculan contra un layout a medio asentar y los reveals/pin
    // quedan corridos. Varios refreshes cubren mounts/fuentes/imagenes tardías.
    const refresh = () => {
      lenis.resize();
      ScrollTrigger.refresh();
      settle();
    };
    // Con una parte en la dirección (`/#precio`), el navegador te acomoda antes de que la página
    // tome su alto de verdad y quedás en otro lado, y cada recarga corre un poco más. Hasta que
    // toques algo, se corrige: al recargar, a donde estabas; si recién entrás, a la parte.
    const hash = window.location.hash;
    const past = backAt(hash);
    const settle = () => {
      const part = document.getElementById(hash.slice(1));
      if (window.__moved || !part || window.location.hash !== hash) return;
      const off = part.getBoundingClientRect().top - past;
      if (Math.abs(off) > 1) lenis.scrollTo(window.scrollY + off, { immediate: true });
    };
    const onLeave = () => {
      const part = document.getElementById(window.location.hash.slice(1));
      const at = part ? `${window.location.hash} ${part.getBoundingClientRect().top}` : "";
      try {
        sessionStorage.setItem(PLACE, at);
      } catch {}
    };
    window.addEventListener("pagehide", onLeave);
    const settleTimers = [window.setTimeout(refresh, 350), window.setTimeout(refresh, 1200)];
    document.fonts?.ready?.then(refresh).catch(() => {});
    window.addEventListener("load", refresh);

    // Los enlaces a una parte bajan suave con Lenis.
    const onAnchorClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.(
        'a[href^="#"]',
      ) as HTMLAnchorElement | null;
      const id = a?.getAttribute("href")?.slice(1);
      if (!id) return; // ignora href="#" (placeholders)
      const target = document.getElementById(id);
      if (!target) return;
      e.preventDefault();
      arrive(target);
      lenis.scrollTo(target);
    };
    document.addEventListener("click", onAnchorClick);

    return () => {
      document.removeEventListener("click", onAnchorClick);
      window.removeEventListener("load", refresh);
      window.removeEventListener("pagehide", onLeave);
      settleTimers.forEach(clearTimeout);
      gsap.ticker.remove(raf);
      lenis.destroy();
      window.__lenis = undefined;
      document.documentElement.classList.remove("lenis");
    };
  }, [isDeck]);

  return null;
}
