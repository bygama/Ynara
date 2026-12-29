"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { env } from "@/lib/env";
import { FEATURES } from "@/lib/features";
import { CALENDAR_PATH, type OnboardingStep, WEB_STEPS } from "../constants";
import { useOnboardingStore } from "../store";

/**
 * API de navegación del onboarding.
 *
 * - `currentStep` lee desde el store (sessionStorage), no desde la URL.
 *   Si hay mismatch (URL vs store), el dispatcher fuerza al usuario al
 *   step real del store (no se permite saltar steps por URL manipulada).
 * - `next()` y `back()` actualizan store + URL juntos.
 * - `goTo()` para volver a un step previo (link "editar" en un resumen).
 */
export function useOnboardingNav(currentFromUrl: OnboardingStep) {
  const router = useRouter();
  const storeStep = useOnboardingStore((s) => s.currentStep);
  const setStep = useOnboardingStore((s) => s.setStep);

  const index = WEB_STEPS.indexOf(currentFromUrl);
  const isFirst = index === 0;
  const isLast = index === WEB_STEPS.length - 1;

  const next = useCallback(() => {
    if (isLast) return;
    const nextSlug = WEB_STEPS[index + 1];
    if (!nextSlug) return;
    setStep(nextSlug);
    // Después de crear la cuenta, «Traé tu calendario» (ADR-041): el paso mismo se salta si
    // la integración no está disponible. Con el diseño nuevo se conecta desde Hoy o Vos.
    if (currentFromUrl === "auth" && env.NEXT_PUBLIC_GOOGLE_CLIENT_ID && !FEATURES.newDesign) {
      router.push(CALENDAR_PATH);
      return;
    }
    router.push(`/onboarding/${nextSlug}`);
  }, [currentFromUrl, index, isLast, router, setStep]);

  const back = useCallback(() => {
    if (isFirst) return;
    const prevSlug = WEB_STEPS[index - 1];
    if (!prevSlug) return;
    setStep(prevSlug);
    router.push(`/onboarding/${prevSlug}`);
  }, [index, isFirst, router, setStep]);

  const goTo = useCallback(
    (slug: OnboardingStep) => {
      setStep(slug);
      router.push(`/onboarding/${slug}`);
    },
    [router, setStep],
  );

  return {
    currentStep: currentFromUrl,
    storeStep,
    index,
    total: WEB_STEPS.length,
    isFirst,
    isLast,
    next,
    back,
    goTo,
  };
}
