"use client";

import { Fragment, useRef } from "react";
import { YnaraLockup } from "@/components/ui/YnaraLockup";
import { hero } from "@/content/ynara";
import { gsap, reducedMotion, registerGsap, useGSAP } from "@/lib/motion";
import { lineReveal } from "@/lib/reveal";
import "./Hero.css";

/**
 * Capítulo 00 — el héroe sobre la seda (olas edge-on). Composición tiwis: el
 * wordmark "Ynara" COLOSAL anclado abajo, y arriba el valor en una línea + CTA.
 * Tensión diagonal, alto contraste (scrim), mucho aire. No es columna centrada.
 */
function Accented({ text }: { text: string }) {
  return (
    <>
      {text.split("*").map((part, i) =>
        i % 2 === 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: texto estático
          <em key={i} className="hero-accent">
            {part}
          </em>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: texto estático
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

export function Hero() {
  const ref = useRef<HTMLElement>(null);

  useGSAP(
    () => {
      const root = ref.current;
      if (!root || reducedMotion()) return;
      registerGsap();

      const eyebrow = root.querySelector(".hero-eyebrow");
      // El lockup es un SVG: el nombre sube desde abajo del borde del propio SVG
      // (que lo recorta, como el mask de líneas) y el isotipo crece en su lugar.
      const word = root.querySelector(".hero-wordmark .ynara-lockup__name");
      const mark = root.querySelector(".hero-wordmark .ynara-lockup__mark");
      const value = root.querySelector<HTMLElement>(".hero-value");
      const aux = gsap.utils.toArray<HTMLElement>(root.querySelectorAll(".hero-aux"));

      gsap.to(root.querySelector(".hero-content"), {
        opacity: 0,
        y: -60,
        ease: "none",
        scrollTrigger: { trigger: root, start: "top top", end: "45% top", scrub: true },
      });

      if (eyebrow) gsap.set(eyebrow, { opacity: 0, y: 18 });
      if (aux.length) gsap.set(aux, { opacity: 0, y: 18 });
      if (mark) gsap.set(mark, { opacity: 0, scale: 0.82, transformOrigin: "center" });
      const valueTween = value
        ? lineReveal(value, { y: "130%", rot: 2.2, dur: 1.1, stagger: 0.12, immediate: true })
        : null;
      // Mismo gesto que el lineReveal de antes: 118 % del alto del nombre (≈470
      // unidades del viewBox), 2° de giro, 1.5 s en power3.inOut.
      if (word) gsap.set(word, { y: 470, rotation: 2, transformOrigin: "0% 100%" });
      const wordTween = word
        ? gsap.to(word, { y: 0, rotation: 0, duration: 1.5, ease: "power3.inOut", paused: true })
        : null;

      const play = () => {
        const tlIn = gsap.timeline();
        if (eyebrow) tlIn.to(eyebrow, { opacity: 1, y: 0, duration: 0.8, ease: "power3.out" }, 0);
        tlIn.call(() => valueTween?.play(), undefined, 0.1);
        if (aux.length)
          tlIn.to(aux, { opacity: 1, y: 0, duration: 0.9, ease: "power3.out", stagger: 0.1 }, 0.5);
        tlIn.call(() => wordTween?.play(), undefined, 0.55);
        if (mark) tlIn.to(mark, { opacity: 1, scale: 1, duration: 1.1, ease: "power3.out" }, 0.55);
      };

      let introSeen = false;
      try {
        introSeen =
          window.__ynaraIntroDone === true || sessionStorage.getItem("ynara-intro") === "1";
      } catch {
        introSeen = window.__ynaraIntroDone === true;
      }
      let played = false;
      const playOnce = () => {
        if (played) return;
        played = true;
        play();
      };
      if (introSeen) {
        gsap.delayedCall(0.2, playOnce);
        return;
      }
      const onDone = () => playOnce();
      window.addEventListener("ynara:intro-done", onDone, { once: true });
      // Failsafe: si el evento del preloader nunca llega, revelá igual a los ~2.4s
      // → el héroe (LCP) nunca queda oculto/colgado en una conexión lenta.
      const failsafe = gsap.delayedCall(2.4, playOnce);
      return () => {
        window.removeEventListener("ynara:intro-done", onDone);
        failsafe.kill();
      };
    },
    { scope: ref },
  );

  return (
    <section ref={ref} className="hero relative" aria-label="Ynara">
      <div className="hero-content">
        <div className="hero-grid">
          <div className="hero-head">
            <p className="hero-eyebrow">{hero.eyebrow}</p>
            <p className="hero-value">
              <Accented text={hero.value} />
            </p>

            <div className="hero-aux hero-ctas">
              <a className="hero-cta-primary" href={hero.ctaPrimary.href}>
                {hero.ctaPrimary.label}
              </a>
              <a className="hero-cta-secondary" href={hero.ctaSecondary.href}>
                {hero.ctaSecondary.label}
              </a>
            </div>

            <p className="hero-badge hero-aux">{hero.badge}</p>
          </div>
          {/* Lo que se ve es el lockup oficial, colosal, en marfil por el mundo
              oscuro del héroe; lo que leen los buscadores y los lectores de
              pantalla es el texto del <h1>, con el nombre y la propuesta de valor. */}
          <h1 className="hero-wordmark">
            <YnaraLockup fluid decorative tone="dark" className="hero-lockup" />
            <span className="sr-only">Ynara — tu asistente personal con memoria</span>
          </h1>
        </div>
      </div>
    </section>
  );
}
