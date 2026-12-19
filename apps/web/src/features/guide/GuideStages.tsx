"use client";

import type { CSSProperties, ReactNode } from "react";
import { Waves } from "@/components/kit/Textures";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import { YnaraMark } from "@/components/ui/YnaraMark";
import { cn } from "@/lib/cn";
import type { GuideSlide } from "./copy";
// Las miniaturas usan las clases de las pantallas reales (el hilo de Agenda, las filas
// de Memoria): siguen al tema, al tamaño de letra y a cualquier cambio de esas pantallas.
import "@/features/agenda/agenda.css";
import "@/features/memory/memory.css";

/**
 * Una pieza de la miniatura. `k` es su turno al armarse (la miniatura entra de a una
 * pieza: primero lo que dijiste, después lo que pasa). `extra`: solo desde 900 px; en el
 * celular la miniatura queda en lo esencial.
 */
function Bit({
  k,
  extra,
  className,
  children,
}: {
  k: number;
  extra?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn("y-guide-bit", extra && "is-extra", className)}
      style={{ "--k": k } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** Lo que dijo la persona: la burbuja propia del chat (el tinte del modo al 12 %). */
function Said({ k, children }: { k: number; children: ReactNode }) {
  return (
    <Bit k={k} className="y-guide-said">
      <p>{children}</p>
    </Bit>
  );
}

function Hablar() {
  return (
    <>
      <Said k={0}>Recordame llamar a mamá mañana a las 18.</Said>
      {/* Contesta Ynara, del lado de Ynara: la esfera de la pantalla de voz, en chico y
          quieta, es quien habla (por escrito o con la voz). */}
      <Bit k={1} className="y-guide-reply">
        <span className="y-guide-orb">
          <span className="y-guide-sphere y-brand-fill">
            <Waves tone="luz" className="y-guide-tide" />
          </span>
          <YnaraDiamond size={20} state="rest" />
        </span>
        <p>Listo, te lo recuerdo mañana a las 18.</p>
      </Bit>
      {/* Donde se dice: el campo, por escrito, con la voz a un toque. */}
      <Bit k={2} extra className="y-guide-field is-wide">
        <span>Decile algo a Ynara…</span>
        <span className="y-guide-voice y-brand-fill">
          <YnaraDiamond size={16} state="rest" />
        </span>
      </Bit>
    </>
  );
}

/** Un nudo del hilo de Agenda, con sus mismas clases (sin botón: acá no se toca). */
function Knot({
  time,
  title,
  sub,
  mode,
  rem,
}: {
  time: string;
  title: string;
  sub: string;
  mode?: string;
  rem?: boolean;
}) {
  return (
    <li
      className={cn("y-agenda-knot", rem && "is-rem")}
      style={mode ? ({ "--c": `var(--m-${mode})` } as CSSProperties) : undefined}
    >
      <div className="y-agenda-knot-btn">
        <time>{time}</time>
        {rem ? <span className="y-check" /> : <i />}
        <span className="y-agenda-what">
          <span className="y-agenda-knot-title">{title}</span>
          <span>{sub}</span>
        </span>
      </div>
    </li>
  );
}

function Dia() {
  return (
    <>
      <Said k={0}>¿Qué tengo hoy?</Said>
      <Bit k={1} className="y-guide-day">
        <ol className="y-agenda-hilo">
          <Knot time="10:00" title="Dentista" sub="Consultorio" mode="productividad" />
          <Knot time="18:00" title="Llamar a mamá" sub="Recordatorio" rem />
        </ol>
      </Bit>
      {/* El aviso, como llega (DESIGN.md §8, Vos → avisos). */}
      <Bit k={2} extra className="y-guide-push">
        <span className="y-guide-push-ico">
          <YnaraMark size={18} variant="mono-light" />
        </span>
        <span className="y-guide-push-txt">
          <b>Llamar a mamá</b>
          <span>Recordatorio · 18:00</span>
          <span className="y-guide-push-acts">
            <span>Hecho</span>
            <span>En 10 minutos</span>
          </span>
        </span>
      </Bit>
    </>
  );
}

/** Una fila de la lista de Memoria, con sus mismas clases y el diamante de su capa. */
function Memory({
  layer,
  title,
  sub,
  children,
}: {
  layer: "is-fact" | "is-moment" | "is-habit";
  title: string;
  sub: string;
  children?: ReactNode;
}) {
  return (
    <li>
      <div className="y-mem-row">
        <span className={cn("y-mem-mark is-sm", layer)} />
        <span className="y-mem-row-main">
          <span className="y-mem-row-title">{title}</span>
          <span className="y-row-sub">{sub}</span>
          {children}
        </span>
      </div>
    </li>
  );
}

function Recuerdo() {
  return (
    <>
      <Said k={0}>Acordate de que los martes tengo fútbol.</Said>
      <Bit k={1} className="y-guide-mem y-surface-noche">
        <ul className="y-mem-list">
          <Memory layer="is-fact" title="Los martes tenés fútbol." sub="Hecho · recién">
            <span className="y-guide-mem-acts">
              <span className="y-btn y-btn-ghost y-btn-sm">Corregir</span>
              <span className="y-btn y-btn-ghost y-btn-sm">Olvidar</span>
            </span>
          </Memory>
          <Memory
            layer="is-moment"
            title="Agendamos el dentista del jueves."
            sub="Momento · ayer"
          />
          <Memory
            layer="is-habit"
            title="Preferís que te recuerde las cosas a la tarde."
            sub="Costumbre"
          />
        </ul>
      </Bit>
    </>
  );
}

const MODE_LINES = [
  { mode: "productividad", label: "Productividad", line: "Agendame dentista el jueves a las 10." },
  { mode: "estudio", label: "Estudio", line: "Ayudame a repasar para el parcial de biología." },
  { mode: "bienestar", label: "Bienestar", line: "Hoy fue un día pesado. ¿Charlamos?" },
  { mode: "vida", label: "Vida", line: "¿Qué cocino con lo que hay en la heladera?" },
] as const;

function Modos() {
  return (
    <>
      {/* El selector de modo, como se abre desde el campo: cada modo con algo para decirle. */}
      <Bit k={0} className="y-guide-menu">
        {MODE_LINES.map((m) => (
          <div
            key={m.mode}
            className={cn("y-guide-menu-row", m.mode === "estudio" && "is-on")}
            style={{ "--c": `var(--m-${m.mode})` } as CSSProperties}
          >
            <span className="y-dot" />
            <span>
              <b>{m.label}</b>
              <span>«{m.line}»</span>
            </span>
          </div>
        ))}
      </Bit>
      <Bit k={1} extra className="y-guide-field">
        <span className="y-dot" style={{ "--c": "var(--m-estudio)" } as CSSProperties} />
        <b>Estudio</b>
        <span>Decile algo a Ynara…</span>
      </Bit>
    </>
  );
}

const STAGES: Record<string, () => ReactNode> = {
  hablar: Hablar,
  dia: Dia,
  memoria: Recuerdo,
  modos: Modos,
};

/**
 * La miniatura de una pantalla de la guía: el momento real de la app que la frase
 * promete, hecho con las piezas del kit y de cada pantalla (no una captura). Es una
 * ilustración: el lector de pantalla la saltea (el ejemplo se dice en el texto).
 */
export function GuideStage({ slide }: { slide: GuideSlide }) {
  const Stage = STAGES[slide.id];
  return Stage ? <Stage /> : null;
}
