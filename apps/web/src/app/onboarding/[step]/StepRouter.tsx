"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import {
  CALENDAR_STEP,
  WEB_STEPS,
  type WebOnboardingStep,
  webStep,
} from "@/features/onboarding/constants";
import { A11yStep } from "@/features/onboarding/steps/A11yStep";
import { AuthStep } from "@/features/onboarding/steps/AuthStep";
import { CalendarStep } from "@/features/onboarding/steps/CalendarStep";
import { ModesStep } from "@/features/onboarding/steps/ModesStep";
import { MoodStep } from "@/features/onboarding/steps/MoodStep";
import { NameStep } from "@/features/onboarding/steps/NameStep";
import { SobreVosStep } from "@/features/onboarding/steps/SobreVosStep";
import { useOnboardingStore } from "@/features/onboarding/store";
import { FEATURES } from "@/lib/features";

type Props = {
  step: WebOnboardingStep;
};

/** ¿La bienvenida de este diseño pide ese paso? */
function isAsked(step: WebOnboardingStep): boolean {
  return step === CALENDAR_STEP ? !FEATURES.newDesign : WEB_STEPS.includes(step);
}

/**
 * Renderiza el step actual según el slug de la URL.
 *
 * Invariante "no podés saltar steps por URL manipulada":
 *   - URL > store → redirigir al currentStep real (bloqueo de adelanto).
 *   - URL < store → sincronizar store con URL (volver atrás es libre).
 *   - URL = store → no-op.
 *   - URL de un paso que este diseño no pide → al currentStep real.
 *
 * **Importante** — el effect depende SOLO de `step` (URL slug), no de
 * `storeStep`. Esto evita la race que se manifestaba al hacer
 * `setStep(next) + router.push(next)` desde un handler: el store cambiaba
 * ANTES de que la URL refrescara, este effect se re-disparaba con la
 * URL vieja y volvía a llamar `setStep(URL=viejo)`, deshaciendo el
 * avance. Leemos `currentStep` con `getState()` (no reactivo) sólo en
 * el momento de comparar, y guardamos en un ref la última URL ya
 * procesada para no re-ejecutar el guard si nada navegó.
 */
export function StepRouter({ step }: Props) {
  const router = useRouter();
  const lastProcessedStep = useRef<WebOnboardingStep | null>(null);

  // El effect reacciona al slug de la URL (`step`, un route segment), no a un
  // evento de UI: el disparador es la navegación de ruta, no hay handler donde
  // mover esta lógica de guard.
  useEffect(() => {
    if (lastProcessedStep.current === step) return;
    lastProcessedStep.current = step;

    // Un borrador a medias puede traer un paso que ya no se pide acá.
    const storeStep = webStep(useOnboardingStore.getState().currentStep);
    if (!isAsked(step)) {
      // react-doctor-disable-next-line react-doctor/nextjs-no-client-side-redirect
      router.replace(`/onboarding/${storeStep}`);
      return;
    }
    // «Traé tu calendario» no vive en el store: se guarda sola con el token del draft.
    if (step === CALENDAR_STEP) return;

    // react-doctor-disable-next-line react-doctor/no-event-handler
    const stepIndexFromUrl = WEB_STEPS.indexOf(step);
    const storeStepIndex = WEB_STEPS.indexOf(storeStep);

    if (stepIndexFromUrl > storeStepIndex) {
      // Guard client-only: compara contra `currentStep` (zustand), inaccesible en SSR.
      // react-doctor-disable-next-line react-doctor/nextjs-no-client-side-redirect
      router.replace(`/onboarding/${storeStep}`);
      return;
    }
    if (stepIndexFromUrl < storeStepIndex) {
      useOnboardingStore.getState().setStep(step);
    }
  }, [step, router]);

  if (!isAsked(step)) return null;

  switch (step) {
    case "auth":
      return <AuthStep />;
    case CALENDAR_STEP:
      return <CalendarStep />;
    case "nombre":
      return <NameStep />;
    case "dia":
      return <MoodStep />;
    case "modos":
      return <ModesStep />;
    case "sobre-vos":
      return <SobreVosStep />;
    case "a11y":
      return <A11yStep />;
  }
}
