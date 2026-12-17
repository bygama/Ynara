"use client";

import type { ReactNode } from "react";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { Waves } from "@/components/kit/Textures";
import { YnaraMarkThemed } from "@/components/ui/YnaraMarkThemed";
import { InstallButton } from "@/features/install/components/InstallButton";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import "../onboarding.css";

type Props = {
  /** Paso actual (0 = el primero) y cuántos hay. */
  current: number;
  total: number;
  /**
   * El paso entra completo en la pantalla (el nombre, el cierre). En el celular
   * las ondas van arriba y un formulario largo pasaría por encima: ahí solo se
   * dibujan si el paso es corto (DESIGN.md v6 §2.8, ninguna onda bajo texto).
   */
  short: boolean;
  /**
   * El perfil ya se guardó (la guía de uso y el cierre): sin «Paso N de N». La guía
   * trae su propio indicador y dos posiciones en pantalla serían ruido.
   */
  done?: boolean;
  children: ReactNode;
};

/**
 * La bienvenida del diseño nuevo (demo `main.js → onboarding`): el póster del
 * territorio. Las ondas detrás, del lado opuesto a la tarjeta; arriba la marca,
 * el paso y, en el primero, «Instalar». En el celular la tarjeta del paso va abajo;
 * en la compu, la marca, el paso y la tarjeta forman una columna medida en la mitad
 * izquierda (la tarjeta la dibuja `StepShell`). Todos los pasos de siempre viven
 * adentro tal cual.
 */
export function PosterFrame({ current, total, short, done = false, children }: Props) {
  const framed = useMediaQuery(BREAKPOINTS.framed);
  const showWaves = framed || short;
  return (
    <div className={cn("y-poster y-onb-poster", !short && "has-opts")}>
      {showWaves ? <Waves className="y-poster-waves" /> : null}
      <header className="y-onb-top">
        <span className="y-poster-brand">
          <YnaraMarkThemed size={36} title="Ynara" />
          <span aria-hidden>Ynara</span>
        </span>
        <span className="y-onb-top-end">
          {done ? null : (
            <span className="y-note y-tnum">
              Paso {Math.min(current + 1, total)} de {total}
            </span>
          )}
          {/* Solo en el primer paso: quien instala a mitad de camino abre la app
              sin la cuenta que estaba creando. */}
          {current === 0 ? <InstallButton className="min-h-11 px-2" /> : null}
        </span>
      </header>
      <main className="y-onb-main">{children}</main>
    </div>
  );
}
