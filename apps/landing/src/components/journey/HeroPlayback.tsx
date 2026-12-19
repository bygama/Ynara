"use client";

import { useEffect, useRef, useState } from "react";
import { hero } from "@/content/ynara";

type Status = "moving" | "paused" | "done";

const LABEL: Record<Status, string> = {
  moving: hero.pause,
  paused: hero.play,
  done: hero.replay,
};

/**
 * El botón del movimiento de la portada: lo pausa mientras dura y, cuando terminó, lo
 * vuelve a pasar. También lo frena si la portada deja de verse, para que nadie se lo
 * pierda por bajar rápido. El movimiento en sí está en `HeroMotion.css`.
 */
export function HeroPlayback() {
  const ref = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<Status>("moving");

  useEffect(() => {
    const section = ref.current?.closest(".hero");
    if (!section) return;
    const watcher = new IntersectionObserver(([entry]) => {
      section.toggleAttribute("data-away", !entry?.isIntersecting);
    });
    watcher.observe(section);

    const onStart = () => setStatus((now) => (now === "done" ? "moving" : now));
    const onEnd = () => {
      const left = section
        .getAnimations({ subtree: true })
        .some((a) => a instanceof CSSAnimation && a.playState !== "finished");
      if (!left) setStatus("done");
    };
    section.addEventListener("animationstart", onStart);
    section.addEventListener("animationend", onEnd);
    return () => {
      watcher.disconnect();
      section.removeEventListener("animationstart", onStart);
      section.removeEventListener("animationend", onEnd);
    };
  }, []);

  useEffect(() => {
    ref.current?.closest(".hero")?.toggleAttribute("data-paused", status === "paused");
  }, [status]);

  const onClick = () => {
    if (status === "done") {
      // Se apagan y se prenden las animaciones: así arrancan todas de cero.
      const section = ref.current?.closest<HTMLElement>(".hero");
      section?.setAttribute("data-rewind", "");
      void section?.offsetWidth;
      section?.removeAttribute("data-rewind");
    }
    setStatus(status === "moving" ? "paused" : "moving");
  };

  return (
    <button
      ref={ref}
      type="button"
      className="hero-playback"
      onClick={onClick}
      aria-label={LABEL[status]}
      title={LABEL[status]}
    >
      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        {status === "moving" && <path d="M5.6 4h3v12h-3zM11.4 4h3v12h-3z" />}
        {status === "paused" && <path d="M6 4.2v11.6l9.5-5.8z" />}
        {status === "done" && (
          <path
            d="M5.3 6.2A6 6 0 1 1 4 10.6M5 2.7v3.8h3.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
    </button>
  );
}
