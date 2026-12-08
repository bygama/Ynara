import {
  A11yPrefsSchema,
  AboutYouSchema,
  ApiErrorBodySchema,
  AuthResponseSchema,
  DisplayNameSchema,
  LoginRequestSchema,
  ModeSchema,
  OnboardingIntakeSchema,
  OnboardRequestSchema,
  PasswordForgotRequestSchema,
  PasswordResetRequestSchema,
  SignupRequestSchema,
} from "@ynara/shared-schemas";
import { z } from "zod";

/*
 * Re-exports + schemas locales del onboarding.
 *
 * Los Zod que tienen contraparte en backend (auth, onboard, displayName,
 * a11y) viven en `packages/shared-schemas`. Acá sólo lo específico de
 * la UI del onboarding: el step-by-step del store, etc.
 */

// ============================================================
// Step 1 · Crear cuenta
// ============================================================

/** Aviso del campo «repetir contraseña» cuando no es igual a la contraseña. */
export const PASSWORD_MISMATCH_COPY = "Las contraseñas no coinciden";

/**
 * Form del alta: el mail y la contraseña que viajan al backend, más la contraseña
 * repetida. La repetida es solo de la pantalla: se compara acá y no se manda.
 */
export const SignupFormSchema = SignupRequestSchema.pick({ email: true, password: true })
  // Código de invitación de la beta cerrada: opcional, solo viaja si trae algo.
  .extend({ passwordConfirm: z.string(), inviteCode: z.string().trim().max(64).optional() })
  .refine((values) => values.password === values.passwordConfirm, {
    path: ["passwordConfirm"],
    message: PASSWORD_MISMATCH_COPY,
  });
export type SignupFormValues = z.infer<typeof SignupFormSchema>;

// ============================================================
// Step 2 · Nombre
// ============================================================

export const NameFormSchema = z.object({
  displayName: DisplayNameSchema,
});
export type NameFormValues = z.infer<typeof NameFormSchema>;

// ============================================================
// Re-export para que features/onboarding no tenga que importar dos paquetes
// ============================================================

export type {
  A11yPrefs,
  AboutYou,
  ApiErrorBody,
  Mode,
  OnboardingIntake,
  OnboardRequest,
} from "@ynara/shared-schemas";
export {
  A11yPrefsSchema,
  AboutYouSchema,
  ApiErrorBodySchema,
  AuthResponseSchema,
  DisplayNameSchema,
  LoginRequestSchema,
  ModeSchema,
  OnboardingIntakeSchema,
  OnboardRequestSchema,
  PasswordForgotRequestSchema,
  PasswordResetRequestSchema,
  SignupRequestSchema,
};
