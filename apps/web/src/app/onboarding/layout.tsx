"use client";

import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { KitRoot } from "@/components/frame/KitRoot";
import { LivingField } from "@/components/ui/LivingField";
import { useCelebrationStore } from "@/features/onboarding/celebration";
import { OnboardingHeader } from "@/features/onboarding/components/OnboardingHeader";
import { PosterFrame } from "@/features/onboarding/components/PosterFrame";
import { CALENDAR_PATH, WEB_STEPS, webStep } from "@/features/onboarding/constants";
import { useCalendarOffered } from "@/features/onboarding/hooks/useCalendarOffered";
import { useOnboardingStore } from "@/features/onboarding/store";
import { entryPath } from "@/lib/entryPath";
import { FEATURES } from "@/lib/features";
import { useUserStore } from "@/stores/user";

/** Ruta del último paso: el que guarda y muestra el cierre. */
const OUTRO_PATH = `/onboarding/${WEB_STEPS.at(-1)}`;

/**
 * Layout del flujo de onboarding.
 *
 * - Si el user ya completó onboarding → redirect a `/hoy` (la tab Hoy del
 *   app shell). Sin esto, un user con `onboardingCompleted=true` que tipea
 *   `/onboarding/*` cae en un 404 muerto.
 * - Excepción: durante el outro (`useCelebrationStore`) el user ya está completo
 *   pero el layout sigue renderizando, y es el outro el que navega a
 *   `/hoy?welcome=true`. La ventana se cierra cuando el layout se desmonta o
 *   cuando la ruta deja el paso del outro (back, o un POST que resolvió tarde).
 * - Header sticky con ProgressDots.
 * - El [step]/page renderiza el step actual; la prop `total/current`
 *   del ProgressDots las pasa cada step que usa StepShell (no las
 *   leo acá porque el layout no sabe en qué slug está cuando se renderiza
 *   con el componente padre del [step]).
 */
export default function OnboardingLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const completed = useUserStore((s) => s.onboardingCompleted);
  const token = useUserStore((s) => s.token);
  const celebrating = useCelebrationStore((s) => s.celebrating);
  const redirectHome = completed && token !== null && !celebrating;

  useEffect(() => {
    // Completo y con sesión activa → directo a `/hoy` (misma condición que
    // `(app)/layout.tsx`, evitando loops si `token` se limpió).
    // react-doctor-disable-next-line react-doctor/nextjs-no-client-side-redirect
    if (redirectHome) router.replace(entryPath());
  }, [redirectHome, router]);

  // La ventana del outro termina con el layout (la navegación a `/hoy` lo
  // desmonta). Cerrarla antes re-dispararía el redirect de arriba, que pisaría
  // la navegación del outro y perdería el `?welcome=true`.
  useEffect(() => () => useCelebrationStore.getState().end(), []);

  // El layout es compartido por todos los pasos: un back durante el outro (o un
  // POST que resolvió con la persona en otro paso) cambia de ruta sin desmontarlo.
  // Fuera del paso del outro la ventana se cierra y vuelve el redirect a `/hoy`.
  // En el camino feliz no corre: el layout se desmonta en el mismo commit que `/hoy`.
  useEffect(() => {
    if (celebrating && pathname !== OUTRO_PATH) useCelebrationStore.getState().end();
  }, [celebrating, pathname]);

  if (redirectHome) return null;

  // Diseño nuevo: el póster del territorio alrededor de los mismos pasos.
  if (FEATURES.newDesign) {
    return (
      <KitRoot>
        <OnboardingPoster pathname={pathname}>{children}</OnboardingPoster>
      </KitRoot>
    );
  }

  // La bienvenida de siempre (interruptor apagado): acá `KitRoot` devuelve los
  // hijos tal cual, sin un nodo de más.
  return (
    <KitRoot>
      <div className="relative isolate flex min-h-screen flex-col">
        {/* Fondo vivo del onboarding (constellation: campo de nodos, la primera
          impresión — DESIGN.md §2.2). Absolute dentro del layout (isolate
          scopea su -z-10); modo default azul de marca: el usuario todavía no
          eligió modos. No interfiere con focus ni pointer. */}
        <LivingField variant="constellation" />
        <OnboardingHeaderWithProgress />
        <main className="flex flex-1 flex-col pb-12">{children}</main>
      </div>
    </KitRoot>
  );
}

/**
 * Lee el step actual del store para alimentar el ProgressDots del header.
 * Vive como sub-componente para evitar re-mounts del layout cuando cambia
 * el step.
 */
function OnboardingHeaderWithProgress() {
  const { index, total } = useStepProgress(usePathname());
  return <OnboardingHeader total={total} current={index} />;
}

/**
 * En qué paso va la persona y cuántos hay. «Traé tu calendario» (ADR-041) es un paso más,
 * entre `auth` y `nombre`, solo cuando se ofrece: el contador cuenta con y sin él.
 */
function useStepProgress(pathname: string): { index: number; total: number } {
  const current = useOnboardingStore((s) => s.currentStep);
  const celebrating = useCelebrationStore((s) => s.celebrating);
  const { offered } = useCalendarOffered();
  const total = WEB_STEPS.length + (offered ? 1 : 0);
  // El cierre resetea el draft (vuelve a `auth`) antes del outro: durante la
  // celebración el progreso queda en el último paso.
  if (celebrating) return { index: total - 1, total };
  const base = WEB_STEPS.indexOf(webStep(current));
  if (pathname === CALENDAR_PATH) return { index: 1, total };
  return { index: offered && base >= 1 ? base + 1 : base, total };
}

/** Pasos cortos: entran enteros en la pantalla y las ondas no pasan por debajo. */
const SHORT_PATHS = new Set(["/onboarding/nombre", CALENDAR_PATH]);

/** El póster del diseño nuevo, con el paso actual (mismo cálculo que el header). */
function OnboardingPoster({ pathname, children }: { pathname: string; children: ReactNode }) {
  const { index, total } = useStepProgress(pathname);
  const celebrating = useCelebrationStore((s) => s.celebrating);
  return (
    <PosterFrame
      current={index}
      total={total}
      short={celebrating || SHORT_PATHS.has(pathname)}
      done={celebrating}
    >
      {children}
    </PosterFrame>
  );
}
