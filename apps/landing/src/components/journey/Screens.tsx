"use client";

import { useRef, useState } from "react";
import { PhoneScreen } from "@/components/ui/Phone";
import { hero, screens } from "@/content/ynara";
import { cn } from "@/lib/cn";
import {
  CALM,
  DESK,
  gsap,
  reducedMotion,
  registerGsap,
  ScrollTrigger,
  useGSAP,
  WIDE,
} from "@/lib/motion";
import { createTies } from "@/lib/ties";
import { fontMarker, fontPen } from "./hero-fonts";
import { Appointment } from "./papers/Appointment";
import { NotebookSheet } from "./papers/NotebookSheet";
import { Paper } from "./papers/Paper";
import { StickyNote } from "./papers/StickyNote";
import "./stage.css";
import "./Screens.css";

/** Cómo arrancan las pantallas: acostadas, giradas y más chicas. */
const TILT = 56;
const TURN = -43;
const SIZE = 0.68;
/** A qué altura va el diamante de la primera y cada cuánto el de la siguiente (en ventanas). */
const FIRST = 0.45;
const GAP = 0.158;
/** Del medio del celular al botón del diamante, en píxeles del celular. */
export const DIAMOND = 394;
/** Cuánto mide cada tramo del hilo antes de estirarlo. Largo a propósito: con 1 px, el zoom del
 *  navegador lo redondea, y al estirarlo el hilo no llega al rombo o se pasa. */
const AXIS = 1000;
/** Qué parte del recorrido se usa para juntarlas. Lo que sigue es para contar cada una. */
const JOIN = 0.31;

/** De qué papel de la portada salió lo que se ve en cada pantalla. */
const PAPERS = [
  <NotebookSheet key="exam" name="exam-again" {...hero.papers.exam} />,
  <Appointment key="appointment" />,
  <StickyNote key="mom" name="mom-again" lines={hero.papers.mom} />,
  <NotebookSheet key="gifts" name="gifts-again" {...hero.papers.gifts} />,
];

const rad = (deg: number) => (deg * Math.PI) / 180;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => n * n * (3 - 2 * n);

/**
 * Las cuatro pantallas de la app. Vienen sueltas, una abajo de la otra, y el hilo que sale
 * del celular de la portada las va enhebrando por el diamante del menú. Al bajar se
 * enderezan alrededor del hilo hasta quedar una sobre otra, adentro del celular. Después el
 * celular queda fijo y va pasando de una a otra, con el papel de donde salió cada cosa; ahí
 * cada nombre es un botón que lleva a su pantalla.
 * En celular se pasan con el dedo, y el hilo va marcando por cuál vas.
 */
export function Screens() {
  const ref = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  // En celular se pasan con el dedo: cuál quedó a la vista.
  const listRef = useRef<HTMLOListElement>(null);
  const [shown, setShown] = useState(0);
  const last = screens.items.length - 1;
  // Con el celular fijo, cada nombre lleva a su pantalla: el tramo en que se cuentan.
  const toldRef = useRef<ScrollTrigger | null>(null);
  const [live, setLive] = useState(false);

  const follow = () => {
    const list = listRef.current;
    const room = list ? list.scrollWidth - list.clientWidth : 0;
    if (list && room > 0) setShown(Math.round((list.scrollLeft / room) * last));
  };
  const show = (i: number) => {
    const list = listRef.current;
    list?.scrollTo({
      left: ((list.scrollWidth - list.clientWidth) * i) / last,
      behavior: reducedMotion() ? "auto" : "smooth",
    });
  };
  /** Baja (o sube) hasta el medio del tramo de una pantalla. */
  const go = (i: number) => {
    const told = toldRef.current;
    if (!told) return;
    const at = JOIN + ((1 - JOIN) * (i + 0.5)) / screens.items.length;
    const y = told.start + (told.end - told.start) * at;
    if (window.__lenis) window.__lenis.scrollTo(y);
    else window.scrollTo({ top: y, behavior: "smooth" });
  };

  useGSAP(
    () => {
      const root = ref.current;
      if (!root) return;
      const stage = root.querySelector<HTMLElement>(".screens-stage");
      const frame = root.querySelector<HTMLElement>(".screens-frame");
      const list = root.querySelector<HTMLElement>(".screens-list");
      const tip = root.querySelector<HTMLElement>(".screens-tip");
      const title = root.querySelector<HTMLElement>(".screens-title");
      const heading = root.querySelector<HTMLElement>(".screens-text h3");
      const sheets = [...root.querySelectorAll<HTMLElement>(".screens-sheet")];
      const texts = [...root.querySelectorAll<HTMLElement>(".screens-text")];
      const axes = [...root.querySelectorAll<HTMLElement>(".screens-axis")];
      if (!stage || !frame || !list || !tip || !title || !heading) return;

      // Una atadura por pantalla: de cada explicación a la parte de la que habla.
      const knot = (beside: boolean) =>
        [...root.querySelectorAll<HTMLElement>(".screens-item")].map((item, i) =>
          createTies(item, screens.items[i]?.ties ?? [], beside),
        );

      const mm = gsap.matchMedia();
      // Con el texto abajo del celular (en celular, o sin movimiento): salen al aparecer, una vez.
      mm.add({ beside: WIDE, desk: DESK, moves: CALM, always: "all" }, (context) => {
        const { beside, desk, moves } = context.conditions ?? {};
        if (beside) return;
        // Se pasa de costado: con el teclado también hay que poder.
        if (!desk) list.tabIndex = 0;
        const ties = knot(false);
        const sizes = new ResizeObserver(() => {
          for (const tie of ties) tie.draw();
        });
        sizes.observe(list);
        const seen = new IntersectionObserver(
          (entries) => {
            for (const { target, isIntersecting } of entries) {
              if (!isIntersecting) continue;
              ties[texts.indexOf(target as HTMLElement)]?.show(0.15);
              seen.unobserve(target);
            }
          },
          { rootMargin: "0px 0px -8% 0px", threshold: 0.6 },
        );
        for (const [i, text] of texts.entries()) {
          if (moves) seen.observe(text);
          else ties[i]?.whole();
        }
        return () => {
          sizes.disconnect();
          seen.disconnect();
          list.removeAttribute("tabindex");
          for (const tie of ties) tie.undo();
        };
      });
      mm.add(WIDE, () => {
        registerGsap();
        root.dataset.live = "";
        // Todo en píxeles y contado desde la esquina de arriba del escenario.
        let k = 1;
        let small = 1; // en notebooks el celular es más grande que el dibujo; sueltas, no
        let tall = 1;
        let x = 0;
        let middle = 0;
        let row = 0;
        let listLeft = 0;
        const measure = () => {
          k = frame.offsetWidth / 404;
          small = Math.min(k, Number.parseFloat(getComputedStyle(title).fontSize) / 92);
          tall = stage.offsetHeight;
          x = frame.offsetLeft + frame.offsetWidth / 2;
          middle = frame.offsetTop + frame.offsetHeight / 2;
          row = heading.offsetHeight;
          listLeft = list.offsetLeft;
        };

        let entered = 0; // cuánto subió la sección hasta quedar fija
        let progress = 0; // cuánto se bajó desde ahí
        const ties = knot(true);
        let before = 1;
        let tied = -1; // cuál tiene el hilo puesto

        const place = () => {
          const closed = smooth(clamp(progress / JOIN));
          const open = 1 - closed;
          const turn = TURN * open;
          const tilt = TILT * open;
          const size = 1 + ((SIZE * small) / k - 1) * open;
          const reach = DIAMOND * k * size;
          const home = middle + DIAMOND * k;
          const lift = reach * Math.cos(rad(turn)) * Math.cos(rad(tilt));
          // El diamante de cada pantalla resbala por el hilo; el resto gira alrededor.
          const apart = sheets.map((_, i) => tall * (FIRST + GAP * i));
          const knots = apart.map((y) => home + (y - home) * open);
          const last = knots[knots.length - 1] ?? home;

          sheets.forEach((sheet, i) => {
            const y = (knots[i] ?? home) - lift - middle;
            sheet.style.transform = `translate(${reach * Math.sin(rad(turn))}px, ${y}px) rotateX(${tilt}deg) rotateZ(${turn}deg) scale(${size})`;
          });

          // Cada nombre arranca al lado de su pantalla y viaja hasta su renglón.
          const top = tall / 2 - (texts.length * row) / 2;
          texts.forEach((text, i) => {
            const dx = (x + 138 * small - listLeft) * open;
            const dy = ((apart[i] ?? 0) - 38 * small - top - row * (i + 0.5)) * open;
            text.style.transform = open
              ? `translate(${dx}px, ${dy}px) scale(${1 - 0.5 * open})`
              : "";
          });

          // El hilo nace en el celular de la portada, que tiene las mismas medidas pero
          // está una ventana más arriba. Al juntarse las pantallas se mete en el diamante.
          const source = home - tall;
          const end = source + (last - source) * entered;
          const start = source + ((knots[0] ?? home) - source) * closed;
          axes.forEach((axis, i) => {
            const from = i === 0 ? start : (knots[i - 1] ?? home);
            const length = Math.min(knots[i] ?? home, end) - from;
            axis.style.transform = `translate(${x}px, ${from}px) scaleY(${Math.max(0, length) / AXIS})`;
          });
          const level = knots.findIndex((y) => y >= end - 0.5);
          tip.style.transform = `translate(${x}px, ${end}px)`;
          tip.style.zIndex = `${20 - level * 2}`;
          tip.style.visibility = entered > 0 ? "visible" : "hidden";

          root.style.setProperty("--open", open.toFixed(4));
          root.toggleAttribute("data-joined", closed > 0.98);
          // Con la sección quieta no pasa nada por debajo del menú: el velo sobra.
          document.documentElement.toggleAttribute("data-still", progress > 0.03 && progress < 1);
          const told = clamp((progress - JOIN) / (1 - JOIN));
          const on = Math.min(sheets.length - 1, Math.floor(told * sheets.length));
          setStep(on);
          const next = closed > 0.98 ? on : -1;
          // Mientras todo se termina de acomodar, el hilo va detrás.
          if (open !== before) ties[tied]?.draw();
          before = open;
          if (next === tied) return;
          ties[tied]?.hide();
          ties[next]?.show(0.3);
          tied = next;
        };

        ScrollTrigger.create({
          trigger: root,
          start: "top bottom",
          end: "top top",
          onRefresh: (self) => {
            entered = self.progress;
            measure();
            place();
            ties[tied]?.draw();
          },
          onUpdate: (self) => {
            entered = self.progress;
            place();
          },
        });
        toldRef.current = ScrollTrigger.create({
          trigger: root,
          start: "top top",
          // El final de abajo es aire: el celular ya se soltó.
          end: () => `+=${root.clientHeight - stage.offsetHeight - air(root)}`,
          onRefresh: (self) => {
            progress = self.progress;
            place();
          },
          onUpdate: (self) => {
            progress = self.progress;
            place();
          },
        });
        setLive(true);
        return () => {
          toldRef.current = null;
          setLive(false);
          delete root.dataset.live;
          root.removeAttribute("data-joined");
          document.documentElement.removeAttribute("data-still");
          for (const el of [...sheets, ...texts, ...axes, tip]) el.removeAttribute("style");
          for (const tie of ties) tie.undo();
        };
      });
    },
    { scope: ref },
  );

  return (
    <section
      ref={ref}
      id="producto"
      className={cn("screens", fontMarker.variable, fontPen.variable)}
      aria-labelledby="screens-title"
      data-wipe-tone="stone"
    >
      <div className="screens-stage">
        <h2 id="screens-title" className="screens-title" data-strand="">
          {screens.title.map((line) => (
            <span key={line}>{line} </span>
          ))}
        </h2>
        <div className="phone screens-frame" aria-hidden="true">
          <div className="phone-screen" />
        </div>
        <div className="screens-steps" style={{ "--at": shown } as React.CSSProperties}>
          <i aria-hidden="true" />
          {screens.items.map((item, i) => (
            <button
              key={item.name}
              type="button"
              aria-current={i === shown ? "true" : undefined}
              onClick={() => show(i)}
            >
              {item.name}
            </button>
          ))}
        </div>
        <ol ref={listRef} className="screens-list" onScroll={follow}>
          {screens.items.map((item, i) => (
            <li
              key={item.name}
              className="screens-item"
              data-on={i === step || undefined}
              data-gone={i < step || undefined}
              data-shown={i === shown || undefined}
              // El hilo pasa por abajo de una pantalla y por encima de la que sigue.
              style={{ "--level": 19 - i * 2 } as React.CSSProperties}
            >
              <div className="screens-paper" aria-hidden="true">
                <Paper>{PAPERS[i]}</Paper>
              </div>
              <i className="screens-axis" aria-hidden="true" />
              <div className="screens-sheet">
                <div className="screens-under" />
                <PhoneScreen
                  screen={item.screen}
                  sizes="(min-width: 900px) 24vw, 72vw"
                  load="ready"
                />
              </div>
              <div className="screens-text">
                <h3>
                  {live ? (
                    <button
                      type="button"
                      aria-current={i === step ? "true" : undefined}
                      onClick={() => go(i)}
                    >
                      {item.name}
                    </button>
                  ) : (
                    item.name
                  )}
                </h3>
                <div>
                  <div className="screens-more">
                    <p>{item.text}</p>
                    <ul>
                      {item.facts.map((fact) => (
                        <li key={fact}>{fact}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
              <svg className="screens-ties" aria-hidden="true">
                {item.ties.map((tie) => (
                  <g key={tie.to}>
                    <path pathLength={1} />
                    <rect x="-5" y="-5" width="10" height="10" rx="2.2" />
                  </g>
                ))}
              </svg>
            </li>
          ))}
        </ol>
        <i className="screens-tip" aria-hidden="true" />
      </div>
      <div className="screens-table" aria-hidden="true" />
    </section>
  );
}

const air = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
