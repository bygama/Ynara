import { ONBOARDING_STEPS, type OnboardingStep, STEP_INDEX } from "@ynara/core/features/onboarding";

export type { OnboardingStep };
// La estructura de steps (orden, índice, tipo) se movió a @ynara/core (ADR-012)
// para compartirla con mobile. Se re-exporta acá para no tocar los call-sites
// que importan desde "../constants". El copy de cada step es web-specific y
// se queda en este archivo.
export { ONBOARDING_STEPS, STEP_INDEX };

export const STEP_COPY: Record<OnboardingStep, { title: string; subtitle: string }> = {
  auth: {
    title: "Creá tu cuenta",
    subtitle:
      "Me hace falta una cuenta para acordarme de vos. Tu memoria es tuya: la podés exportar, y nuestras charlas, sus resúmenes y los hechos que aprendo de vos se guardan cifrados. Para responderte uso modelos de proveedores externos: les paso solo lo necesario, y solo trabajo con los que no entrenan con tus datos.",
  },
  nombre: {
    title: "¿Cómo te llamo?",
    subtitle: "Lo uso solo cuando hablo con vos.",
  },
  dia: {
    title: "¿Cómo viene tu día, en general?",
    subtitle: "Elegí lo que aplique. Te voy a entender mejor.",
  },
  modos: {
    title: "¿Para qué te puedo servir?",
    subtitle: "Empezás por lo que te interese. Después abrís más.",
  },
  "sobre-vos": {
    title: "Contame un poco de vos",
    subtitle: "Para conocerte y acordarme de quién sos. Es opcional.",
  },
  a11y: {
    title: "Ajustemos cómo se lee.",
    subtitle: "Lo cambiás cuando quieras.",
  },
};

/**
 * Copy específico de los dos modos visuales del step `auth` (signup y
 * login). `STEP_COPY.auth` mantiene el copy de signup por compatibilidad
 * con el header. `LoginForm` lee desde `AUTH_STEP_COPY.login`, que no lleva
 * subtítulo: quien vuelve ya sabe a qué viene.
 */
export const AUTH_STEP_COPY = {
  signup: STEP_COPY.auth,
  login: {
    title: "Qué bueno verte de nuevo",
  },
} as const;

export type MoodOption = {
  value: string;
  label: string;
  hint?: string;
};

export const MOOD_OPTIONS: readonly MoodOption[] = [
  { value: "tranquilo", label: "Tranquilo, con tiempo" },
  { value: "ocupado", label: "Ocupado, varias cosas" },
  { value: "estresado", label: "Estresado" },
  { value: "confuso", label: "Confuso, no sé por dónde arrancar" },
  { value: "creativo", label: "Creativo, con ideas" },
  { value: "cansado", label: "Cansado" },
] as const;

/** Modo pre-marcado por default en Step 4 (modos) — fuente única en core. */
export { DEFAULT_MODE } from "@/components/ui/modes";
