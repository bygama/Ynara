"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSlideActive } from "./deck-context";
import "./DeckVoice.css";

/**
 * DeckVoice — un audio de Ynara dentro de una lámina. Nunca arranca solo: suena
 * con el botón o con la tecla `A` (solo si la lámina está activa), y otra vez lo
 * corta y lo deja en el principio. Al salir de la lámina se calla. El archivo se
 * precarga con el deck, para no depender de internet en el momento. Mientras
 * habla, el rombo de la marca late; con reduced-motion queda encendido, quieto.
 */
export function DeckVoice({
  index,
  src,
  label,
  playingLabel,
  transcript,
}: {
  index: number;
  src: string;
  label: string;
  playingLabel: string;
  /** Lo que dice el audio, para lectores de pantalla. */
  transcript: string;
}) {
  const isActive = useSlideActive(index);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const el = new Audio(src);
    el.preload = "auto";
    const on = () => setPlaying(true);
    const off = () => setPlaying(false);
    el.addEventListener("play", on);
    el.addEventListener("pause", off);
    el.addEventListener("ended", off);
    el.load();
    audio.current = el;
    return () => {
      el.pause();
      el.removeEventListener("play", on);
      el.removeEventListener("pause", off);
      el.removeEventListener("ended", off);
      audio.current = null;
    };
  }, [src]);

  const toggle = useCallback(() => {
    const el = audio.current;
    if (!el) return;
    if (el.paused) {
      el.currentTime = 0;
      // Si el navegador no lo deja sonar, el botón vuelve a su estado de reposo.
      el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  }, []);

  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (e.key.toLowerCase() !== "a") return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, toggle]);

  useEffect(() => {
    if (!isActive) audio.current?.pause();
  }, [isActive]);

  return (
    <div className="deck-voice" data-reveal>
      <button
        type="button"
        className="deck-voice__btn"
        data-playing={playing || undefined}
        aria-keyshortcuts="a"
        title="Tecla A"
        onClick={toggle}
      >
        <span className="deck-voice__mark" aria-hidden />
        <span>{playing ? playingLabel : label}</span>
      </button>
      <p className="sr-only">{transcript}</p>
    </div>
  );
}
