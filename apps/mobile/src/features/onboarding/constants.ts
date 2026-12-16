import type { OnboardingStepId } from "./steps";

/**
 * Copy de cada step del onboarding (mobile). El mismo tono que la web
 * (apps/web/src/features/onboarding/constants.ts); el copy es platform-specific
 * (la UI difiere), así que vive en cada app. Tipado contra la lista mobile de
 * pasos (incluye "sobre-vos").
 */
export const STEP_COPY: Record<
  OnboardingStepId,
  { eyebrow: string; title: string; subtitle: string }
> = {
  auth: {
    eyebrow: "Paso 1 — Cuenta",
    title: "Antes que nada",
    subtitle: "Me hace falta una cuenta para acordarme de vos.",
  },
  nombre: {
    eyebrow: "Paso 2 — Tu nombre",
    title: "¿Cómo te llamo?",
    subtitle: "Lo uso solo cuando hablo con vos.",
  },
  dia: {
    eyebrow: "Paso 3 — Tu día",
    title: "¿Cómo viene tu día, en general?",
    subtitle: "Elegí lo que aplique. Te voy a entender mejor.",
  },
  modos: {
    eyebrow: "Paso 4 — Con qué te ayudo",
    title: "¿Con qué te puedo ayudar?",
    subtitle: "Empezás por lo que te interese. Después abrís más.",
  },
  "sobre-vos": {
    eyebrow: "Paso 5 — Sobre vos",
    title: "Contame un poco de vos",
    subtitle: "Para conocerte y acordarme de quién sos. Es opcional.",
  },
  a11y: {
    eyebrow: "Paso 6 — Cómo se lee",
    title: "Ajustemos cómo se lee.",
    subtitle: "Lo cambiás cuando quieras.",
  },
};

/**
 * Copy de los dos modos visuales del step `auth` (signup y login) — verbatim de
 * apps/web/.../onboarding/constants.ts. Signup reusa el copy de `STEP_COPY.auth`.
 */
export const AUTH_STEP_COPY = {
  signup: { title: STEP_COPY.auth.title, subtitle: STEP_COPY.auth.subtitle },
  login: {
    title: "Bienvenido de vuelta",
    subtitle: "Ingresá con tu cuenta existente.",
  },
} as const;

/** Máximo de moods seleccionables en el step "Tu día" (igual que la web). */
export const MAX_MOOD = 2;

export type MoodOption = {
  value: string;
  label: string;
  hint?: string;
};

// Opciones del step "Tu día" — verbatim de apps/web/.../onboarding/constants.ts.
export const MOOD_OPTIONS: readonly MoodOption[] = [
  { value: "tranquilo", label: "Tranquilo, con tiempo" },
  { value: "ocupado", label: "Ocupado, varias cosas" },
  { value: "estresado", label: "Estresado" },
  { value: "confuso", label: "Confuso, no sé por dónde arrancar" },
  { value: "creativo", label: "Creativo, con ideas" },
  { value: "cansado", label: "Cansado" },
] as const;
