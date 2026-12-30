import {
  type Dedication,
  ONBOARDING_STEPS,
  type OnboardingStep,
} from "@ynara/core/features/onboarding";
import { FEATURES } from "@/lib/features";

export type { OnboardingStep };
// La estructura de steps (orden, tipo) se movió a @ynara/core (ADR-012)
// para compartirla con mobile. Se re-exporta acá para no tocar los call-sites
// que importan desde "../constants". El copy de cada step es web-specific y
// se queda en este archivo.
export { ONBOARDING_STEPS };

/**
 * Los pasos que pide la bienvenida en la web, en orden. Con el diseño nuevo, solo lo que
 * hace falta para empezar: cuenta, nombre y para qué la querés. Lo demás espera adentro:
 * el día y «sobre vos» en `/tu/contame`, cómo se lee y el calendario en Vos.
 */
export const WEB_STEPS: readonly OnboardingStep[] = FEATURES.newDesign
  ? ["auth", "nombre", "modos"]
  : ONBOARDING_STEPS;

/**
 * El paso que corresponde a uno guardado en el borrador o pedido por la URL. Los que ya no
 * se piden venían todos después del nombre: siguen en `modos`.
 */
export function webStep(step: OnboardingStep): OnboardingStep {
  return WEB_STEPS.includes(step) ? step : "modos";
}

/**
 * El paso «Traé tu calendario» (ADR-041 D8) es solo de la web, del diseño de siempre, y condicional: no está en
 * `ONBOARDING_STEPS` de core (mobile recorre esa lista) ni en el store del draft. Va entre
 * `auth` y `nombre`, y solo se ofrece con `NEXT_PUBLIC_GOOGLE_CLIENT_ID` y si el backend dice
 * que Google Calendar está disponible.
 */
export const CALENDAR_STEP = "calendario";
export const CALENDAR_PATH = `/onboarding/${CALENDAR_STEP}`;
export type WebOnboardingStep = OnboardingStep | typeof CALENDAR_STEP;

export const CALENDAR_STEP_COPY = {
  title: "Traé tu calendario",
  subtitle:
    "Leo tus eventos de Google Calendar solo para mostrártelos en Hoy y en Agenda. No escribo nada en Google, y lo desconectás cuando quieras desde Vos.",
  unverified:
    "Si Google te avisa que la app no está verificada, elegí seguir: es normal por ahora.",
} as const;

export const STEP_COPY: Record<OnboardingStep, { title: string; subtitle: string }> = {
  auth: {
    title: "Creá tu cuenta",
    subtitle: "Soy Ynara, tu asistente personal. Te ayudo a organizar el día y me acuerdo de vos.",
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
    title: "¿Con qué te puedo ayudar?",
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
 * Los títulos que, con el nombre del paso 2 ya cargado, lo usan. Solo donde suena
 * natural (no en todos: repetido cansa). Sin nombre vale el de `STEP_COPY`.
 */
const TITLE_WITH_NAME: Partial<Record<OnboardingStep, (name: string) => string>> = {
  dia: (name) => `¿Cómo viene tu día, ${name}?`,
  "sobre-vos": (name) => `${name}, contame un poco de vos`,
};

/** El título del paso, con el nombre de la persona donde corresponde. */
export function stepTitle(step: OnboardingStep, displayName: string): string {
  const name = displayName.trim();
  const withName = TITLE_WITH_NAME[step];
  return name && withName ? withName(name) : STEP_COPY[step].title;
}

/**
 * Aviso de privacidad del alta. `short` es lo que se ve de entrada; `full`, lo que abre
 * «Ver más».
 *
 * Dos cuidados al tocar el corto:
 *  - No puede prometer más que el completo. Cifradas van las charlas, sus resúmenes y los
 *    hechos; las costumbres (memoria procedural) no, así que no vale «tu memoria se guarda
 *    cifrada».
 *  - No puede callar que para responder se usan proveedores externos (ADR-028).
 */
export const AUTH_PRIVACY_COPY = {
  short:
    "Tu memoria es tuya y nuestras charlas se guardan cifradas. Para responderte uso proveedores externos que no entrenan con tus datos.",
  full: "Tu memoria es tuya: la podés exportar, y nuestras charlas, sus resúmenes y los hechos que aprendo de vos se guardan cifrados. Para responderte uso modelos de proveedores externos: les paso solo lo necesario, y solo trabajo con los que no entrenan con tus datos.",
} as const;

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

/** En la entrada, después de que la sesión se cerró sola. */
export const SESSION_ENDED_COPY =
  "Se cerró tu sesión y hay que entrar de nuevo. Si cambiaste la contraseña hace poco, probá con la nueva.";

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

export const DEDICATION_OPTIONS: readonly { value: Dedication; label: string }[] = [
  { value: "estudio", label: "Estudio" },
  { value: "trabajo", label: "Trabajo" },
  { value: "ambos", label: "Ambos" },
  { value: "otro", label: "Otro" },
];

/** El primer logro: algo anotado antes de entrar. */
export const FIRST_THING_COPY = {
  title: "¿Qué no te podés olvidar esta semana?",
  subtitle: "Escribilo como te sale. Con un día o una hora te armo un recordatorio.",
} as const;

/** Lo que se tocó de ejemplo queda escrito en el campo, para cambiarlo. */
export const FIRST_THING_EXAMPLES = [
  "Pagar la luz el viernes",
  "Turno con el dentista el jueves a las 16",
  "Mandar un mail pendiente",
] as const;

/** Modo pre-marcado por default en Step 4 (modos) — fuente única en core. */
export { DEFAULT_MODE } from "@/components/ui/modes";
