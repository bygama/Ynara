import { z } from "zod";
import { ModeSchema } from "./modes";

/*
 * Schemas del onboarding completo. Algunos campos se completan en Sesión 4
 * del plan; los dejo definidos acá para que el resto del onboarding pueda
 * importarlos sin futuro refactor.
 */

export const DisplayNameSchema = z
  .string()
  .trim()
  .min(2, "Mínimo 2 caracteres")
  .max(40, "Máximo 40 caracteres")
  .regex(/^[\p{L}\p{M}'\- ]+$/u, "Sólo letras, espacios, apóstrofes o guiones");

export const A11yPrefsSchema = z.object({
  textSize: z.enum(["sm", "md", "lg"]),
  highContrast: z.boolean(),
  motion: z.enum(["auto", "reduce", "normal"]),
});
export type A11yPrefs = z.infer<typeof A11yPrefsSchema>;

/**
 * @deprecated Usar `OnboardingIntakeSchema`. Era el contrato camelCase que solo
 * gateaba validación local (no había endpoint que lo recibiera); ahora el intake
 * viaja a `POST /v1/onboarding` con el shape extendido (incluye `about`). Se
 * mantiene como base de `OnboardingIntakeSchema` y por compat de re-exports.
 */
export const OnboardRequestSchema = z.object({
  displayName: DisplayNameSchema,
  mood: z.array(z.string()).max(2),
  moodFreeText: z.string().max(160).optional(),
  interestedModes: z.array(ModeSchema).min(1, "Elegí al menos uno"),
  a11y: A11yPrefsSchema,
});
export type OnboardRequest = z.infer<typeof OnboardRequestSchema>;

/**
 * A qué se dedica el usuario (step "sobre-vos"). **Fuente canónica** (mirror del
 * `Literal` de `AboutYou.dedication` en Pydantic). `@ynara/core` re-exporta este
 * tipo para el draft del onboarding en vez de duplicar la unión.
 */
export const DedicationSchema = z.enum(["estudio", "trabajo", "ambos", "otro"]);
export type Dedication = z.infer<typeof DedicationSchema>;

/**
 * "Sobre vos" del onboarding (camelCase, FE-facing). Mirror de `AboutYou`
 * (Pydantic) — el wire es snake_case y lo mapea `submitOnboarding` en
 * `@ynara/core`. Señal **memory-bound**: el backend la siembra en memoria, y la
 * respuesta dice cuánto guardó (`OnboardingOutSchema`). `dedication` nullable: el
 * step puede dejarse sin elegir. Free-text acotado (anti-inflado, `<=200`).
 */
export const AboutYouSchema = z.object({
  dedication: DedicationSchema.nullable(),
  studyWhat: z.string().max(200),
  workWhat: z.string().max(200),
  purpose: z.string().max(200),
  interests: z.string().max(200),
});
export type AboutYou = z.infer<typeof AboutYouSchema>;

/**
 * Intake completo del onboarding (camelCase, FE-facing). Mirror de
 * `OnboardingIntake` (Pydantic, fuente de verdad; el wire es snake_case) — ADR-026.
 * Es lo que `submitOnboarding` (@ynara/core) valida antes de mapear al wire y
 * mandar a `POST /v1/onboarding`. Reemplaza al `OnboardRequestSchema` huérfano:
 * extiende su shape con `about` (sobre-vos).
 */
export const OnboardingIntakeSchema = OnboardRequestSchema.extend({
  about: AboutYouSchema.nullable(),
});
export type OnboardingIntake = z.infer<typeof OnboardingIntakeSchema>;

export const OnboardResponseSchema = z.object({
  ok: z.literal(true),
  onboardedAt: z.number(),
});
export type OnboardResponse = z.infer<typeof OnboardResponseSchema>;

/*
 * Perfil del backend — mirror de `/v1/users/me` (Tanda 1, ya en `main`). "Pydantic
 * gana, Zod sigue": si el backend cambia el contrato, se corrige este mirror en el
 * mismo PR. Tabla `users` operativa (no sagrada).
 */

/** Días de retención de memoria sensible. Pydantic: `int (30..365)`. */
export const RetentionDaysSchema = z.number().int().min(30).max(365);

/** Tema de la interfaz (Marfil, Noche o el del sistema). */
export const ThemeSchema = z.enum(["light", "dark", "system"]);
export type Theme = z.infer<typeof ThemeSchema>;

/** Velocidad de la voz guardada: el deslizador de «Vos → Voz», 0.8 a 1.3. */
export const VoiceSpeedSchema = z.number().min(0.8).max(1.3);

/** Con cuántos minutos de anticipación se puede avisar un evento (sin guardar: 10). */
export const NotifyLeadMinutesSchema = z.union([
  z.literal(5),
  z.literal(10),
  z.literal(15),
  z.literal(30),
  z.literal(60),
]);
export type NotifyLeadMinutes = z.infer<typeof NotifyLeadMinutesSchema>;

/** Hora local de «Tu día», `"HH:MM"`: de 05:00 a 11:55, cada 5 minutos (sin guardar: 08:30). */
export const DailyTimeSchema = z.string().regex(/^(0[5-9]|1[01]):[0-5][05]$/);

/**
 * `preferences` de `PATCH /v1/users/me` — mirror de `PreferencesPatch` (Pydantic,
 * `extra=forbid`). El backend lo MERGEA sobre lo guardado: cambia solo lo que viene,
 * `a11y` campo por campo, y nunca pisa `interested_modes`. Como en Pydantic, `null` en
 * un campo es lo mismo que no mandarlo («no tocar»).
 *
 * `memory_paused` pausa la memoria: no se guarda nada nuevo de las charlas, ni por turno
 * ni al cerrar la sesión. Leer (`memory.search`, el contexto del chat) y olvidar
 * (`memory.delete`) siguen andando. Borde: si la persona pausa, charla, reactiva y recién
 * después se cierra la sesión, esa charla sí se resume. El onboarding tampoco guarda nada
 * en memoria con la pausa puesta (`OnboardingOutSchema.facts_skipped`).
 */
export const PreferencesPatchSchema = z
  .object({
    theme: ThemeSchema.nullable().optional(),
    a11y: z
      .object({
        text_size: z.enum(["sm", "md", "lg"]).nullable().optional(),
        high_contrast: z.boolean().nullable().optional(),
        motion: z.enum(["auto", "reduce", "normal"]).nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    hands_free: z.boolean().nullable().optional(),
    speak_replies: z.boolean().nullable().optional(),
    voice_speed: VoiceSpeedSchema.nullable().optional(),
    memory_paused: z.boolean().nullable().optional(),
    // Avisos por Web Push, por tipo (Pydantic: default `true`). El permiso del navegador y
    // la suscripción son del dispositivo; estos tres son de la cuenta.
    notify_reminders: z.boolean().nullable().optional(),
    notify_events: z.boolean().nullable().optional(),
    notify_daily: z.boolean().nullable().optional(),
    notify_events_lead_min: NotifyLeadMinutesSchema.nullable().optional(),
    notify_daily_time: DailyTimeSchema.nullable().optional(),
  })
  .strict();
export type PreferencesPatch = z.infer<typeof PreferencesPatchSchema>;

/**
 * Body de `PATCH /v1/users/me` — update parcial del perfil propio. Todos los
 * campos opcionales (`exclude_none` en el backend: un PATCH sin campos es no-op).
 * `display_name` reutiliza la validación del onboarding (más estricta que el
 * `<=40` del backend: tightening de cliente sobre lo que se manda). `preferences`
 * se mergea en el servidor (ver `PreferencesPatchSchema`).
 */
export const UserUpdateSchema = z.object({
  preferences: PreferencesPatchSchema.optional(),
  display_name: DisplayNameSchema.optional(),
  onboarding_completed: z.boolean().optional(),
  retention_sensitive_days: RetentionDaysSchema.optional(),
  // Huso horario IANA del cliente (ej. "America/Argentina/Buenos_Aires"). Acá
  // solo validamos que sea un string no vacío; el formato IANA fuerte lo valida
  // el backend (Pydantic). El onboarding lo inyecta con el huso del browser.
  time_zone: z.string().min(1).optional(),
});
export type UserUpdate = z.infer<typeof UserUpdateSchema>;

/**
 * Body de `DELETE /v1/users/me` — borrado de la cuenta. Mirror de `AccountDeleteRequest`
 * (Pydantic, `extra=forbid`): exactamente uno de los dos (ADR-032 D6).
 *
 * - `password`: la contraseña actual. El backend no le pone topes de largo (igual que al
 *   login); acá solo se exige que no venga vacía, como el `LoginRequestSchema`.
 * - `google_credential`: un ID token nuevo de Google, pedido con el `nonce` de
 *   `POST /v1/users/me/delete-challenge` (1..8192, como en el backend).
 *
 * `strict()` para no mandar nada de más.
 */
export const AccountDeleteRequestSchema = z
  .object({
    password: z.string().min(1, "Ingresá tu contraseña").optional(),
    google_credential: z.string().min(1).max(8192).optional(),
  })
  .strict()
  .refine((body) => (body.password === undefined) !== (body.google_credential === undefined), {
    message: "Confirmá con tu contraseña o con Google",
  });
export type AccountDeleteRequest = z.infer<typeof AccountDeleteRequestSchema>;

/**
 * Respuesta de `POST /v1/users/me/delete-challenge` (ADR-032 D6). Mirror de
 * `DeleteChallengeOut`: el `nonce` que la web le pasa a Google para pedir el ID token que
 * confirma el borrado. Vale 5 minutos y sirve una sola vez.
 */
export const DeleteChallengeOutSchema = z.object({
  nonce: z.string().min(1),
});
export type DeleteChallengeOut = z.infer<typeof DeleteChallengeOutSchema>;

/**
 * a11y como vive en `users.preferences` (JSONB) — **snake_case del wire**.
 * Distinto de `A11yPrefsSchema` (camelCase, FE-facing): este espeja lo que el
 * backend ESCRIBE/DEVUELVE en la columna (`A11yPrefs` de Pydantic).
 */
const A11yPrefsWireSchema = z.object({
  text_size: z.enum(["sm", "md", "lg"]),
  high_contrast: z.boolean(),
  motion: z.enum(["auto", "reduce", "normal"]),
});

/**
 * Forma de `users.preferences` (JSONB) que viaja en `UserOut`. Mirror de
 * `UserPreferences` (Pydantic). **Todo opcional**: las filas pre-onboarding
 * tienen `{}` (sin modos ni a11y) y deben validar igual. Lo OPERATIVO del
 * onboarding (modos de interés + a11y) que el FE hidrata en G3. "Pydantic gana,
 * Zod sigue".
 */
export const UserPreferencesSchema = z.object({
  interested_modes: z.array(ModeSchema).optional(),
  a11y: A11yPrefsWireSchema.optional(),
  // Ajustes de «Vos» (`PreferencesPatch`): opcionales, una cuenta que nunca los tocó no
  // los tiene. Mismos valores que acepta el PATCH.
  theme: ThemeSchema.optional(),
  hands_free: z.boolean().optional(),
  speak_replies: z.boolean().optional(),
  voice_speed: VoiceSpeedSchema.optional(),
  memory_paused: z.boolean().optional(),
  // Avisos por tipo: sin la clave valen `true` (el default de Pydantic).
  notify_reminders: z.boolean().optional(),
  notify_events: z.boolean().optional(),
  notify_daily: z.boolean().optional(),
  notify_events_lead_min: NotifyLeadMinutesSchema.optional(),
  notify_daily_time: DailyTimeSchema.optional(),
});
export type UserPreferences = z.infer<typeof UserPreferencesSchema>;

/**
 * Respuesta de `PATCH /v1/users/me` (y `GET /v1/auth/me`): `UserOut`. **Nunca**
 * incluye `password_hash`. `retention_sensitive_days` va como entero pelado (la
 * respuesta refleja el valor guardado; el rango lo garantiza el backend).
 *
 * `display_name` es nullable: el modelo Pydantic (`User.display_name: str | None`)
 * puede devolver `null` cuando el usuario todavía no completó el paso de nombre
 * (ej. registro efímero sin onboarding). "Pydantic gana, Zod sigue."
 *
 * `preferences` es la columna JSONB operativa (modos + a11y). Default `{}` para
 * tolerar respuestas sin la clave (defensivo; el backend siempre la manda).
 */
export const UserOutSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  display_name: z.string().nullable(),
  // El backend (UserBase) SIEMPRE serializa estos dos; `.default()` los hace
  // tolerantes a respuestas/fixtures que los omitan (mismo criterio defensivo que
  // `preferences`). `is_ephemeral` es vestigial en el FE pero el backend lo manda;
  // `time_zone` queda disponible para hidratación futura.
  is_ephemeral: z.boolean().default(false),
  onboarding_completed: z.boolean(),
  time_zone: z.string().default("UTC"),
  retention_sensitive_days: z.number().int(),
  preferences: UserPreferencesSchema.default({}),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
  // Cómo entra la cuenta (ADR-032 D3): con contraseña, con Google o con las dos. Una
  // cuenta efímera no tiene ninguna. `.default(false)` tolera respuestas y exports
  // anteriores que no las traen.
  has_password: z.boolean().default(false),
  has_google: z.boolean().default(false),
});
export type UserOut = z.infer<typeof UserOutSchema>;

/**
 * Respuesta de `POST /v1/onboarding` — mirror de `OnboardingOut` (Pydantic): el perfil y qué
 * pasó con lo que contó la persona, sin contenido. Un 200 no dice que se guardó: el fallo se
 * mira en `facts_failed` (la dedicación puede guardarse aunque fallen todos los hechos).
 * `facts_skipped`: `paused`, memoria en pausa y no se guardó nada; `already_saved`, los hechos
 * ya eran de un envío anterior. Opcionales porque una API anterior no los manda.
 */
export const OnboardingOutSchema = UserOutSchema.extend({
  facts_saved: z.number().int().nonnegative().optional(),
  facts_failed: z.number().int().nonnegative().optional(),
  facts_skipped: z.enum(["paused", "already_saved"]).nullable().optional(),
});
export type OnboardingOut = z.infer<typeof OnboardingOutSchema>;
