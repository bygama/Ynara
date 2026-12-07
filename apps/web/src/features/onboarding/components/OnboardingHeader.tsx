"use client";

import { ProgressDots } from "@/components/ui/ProgressDots";
import { YnaraMarkThemed } from "@/components/ui/YnaraMarkThemed";
import { InstallButton } from "@/features/install/components/InstallButton";
import { cn } from "@/lib/cn";

type Props = {
  total: number;
  current: number;
  className?: string;
};

/**
 * Header sticky del onboarding: YnaraMark + ProgressDots centrado y, en el primer
 * paso, el botón «Instalar» a la derecha si Ynara se puede instalar acá.
 *
 * Layout: contenedor centrado (max-w 640) con mismo eje que el StepShell.
 * Background semi-transparente con `backdrop-blur-md` para que el campo vivo
 * del layout se atenúe detrás sin ocultarse del todo. `sticky top-0 z-20` lo
 * deja fijo mientras se scrollea.
 */
export function OnboardingHeader({ total, current, className }: Props) {
  return (
    <header
      className={cn(
        "sticky top-0 z-20 w-full border-b border-[var(--color-border)]/40 bg-[color-mix(in_srgb,var(--color-bg-canvas)_82%,transparent)] backdrop-blur-md",
        className,
      )}
    >
      {/* Los dos costados miden lo mismo (`flex-1`): así el ProgressDots queda
          centrado haya o no botón a la derecha. */}
      <div className="mx-auto flex w-full max-w-[640px] items-center gap-3 px-6 py-3.5 sm:px-10">
        <div className="flex flex-1 justify-start">
          <YnaraMarkThemed size={32} title="Ynara" />
        </div>
        <ProgressDots total={total} current={current} ariaLabel="Progreso del onboarding" />
        <div className="flex flex-1 justify-end">
          {/* Solo en el primer paso: quien instala a mitad de camino abre la app sin
              la cuenta que estaba creando. 44 px de alto para el dedo; los márgenes
              negativos evitan que estire el header y alinean el texto con la columna. */}
          {current === 0 ? <InstallButton className="-my-1.5 -mr-2 min-h-11 px-2" /> : null}
        </div>
      </div>
    </header>
  );
}
