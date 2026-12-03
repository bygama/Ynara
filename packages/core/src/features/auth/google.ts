import { ApiError } from "../../api";

/*
 * Errores del ingreso con Google (ADR-032 D1 y D2), compartidos web + mobile.
 *
 * El 409 de `POST /v1/auth/google` trae `{ detail: { code, message } }`: el copy lo elige el
 * cliente por `code`, como en el registro por invitación. El resto se elige por status.
 * Después de cualquiera de estos errores el token de Google ya quedó usado: el copy invita
 * a volver a tocar el botón, que pide uno nuevo.
 */

export const GOOGLE_SIGN_IN_ERROR_CODES = [
  "google_link_requires_password",
  "google_account_conflict",
] as const;
export type GoogleSignInErrorCode = (typeof GOOGLE_SIGN_IN_ERROR_CODES)[number];

/** Mensaje accionable por motivo del 409, en rioplatense. */
export const GOOGLE_SIGN_IN_CONFLICT_COPY: Record<GoogleSignInErrorCode, string> = {
  google_link_requires_password: "Ya tenés una cuenta con este mail. Entrá con tu contraseña.",
  google_account_conflict: "Este mail ya está unido a otra cuenta de Google. Entrá con esa cuenta.",
};

/** Aviso para una cuenta que este ingreso unió con Google (`account_linked`). */
export const GOOGLE_ACCOUNT_LINKED_COPY =
  "Unimos tu cuenta con Google. Desde ahora entrás con Google: tu contraseña ya no sirve.";

const GOOGLE_SIGN_IN_STATUS_COPY: Record<number, string> = {
  401: "No pudimos validar tu cuenta de Google. Probá de nuevo.",
  404: "El ingreso con Google no está disponible ahora. Entrá con tu mail.",
  429: "Hubo muchos intentos seguidos. Esperá unos minutos y probá de nuevo.",
  503: "No pudimos completar el ingreso con Google. Probá de nuevo en un rato.",
};

const GOOGLE_SIGN_IN_FALLBACK_COPY = "Algo no anduvo con Google. Probá de nuevo en un momento.";

const GOOGLE_SIGN_IN_INCOMPLETE_COPY =
  "Entraste con Google, pero no pudimos cargar tu cuenta. Probá de nuevo en un momento.";

/**
 * El backend aceptó el ingreso con Google pero el `GET /v1/auth/me` de después falló.
 *
 * Se distingue porque el ingreso ya tuvo efecto: si `accountLinked` es `true`, la cuenta
 * ya quedó unida y la contraseña ya no sirve, y eso hay que decirlo aunque el resto falle
 * (el próximo ingreso entra sin unir y no lo volvería a avisar). El error original queda en
 * `cause`.
 */
export class GoogleSignInIncompleteError extends Error {
  readonly accountLinked: boolean;

  constructor(cause: unknown, accountLinked: boolean) {
    super("google: el ingreso salió pero el me falló", { cause });
    this.name = "GoogleSignInIncompleteError";
    this.accountLinked = accountLinked;
  }
}

function isGoogleSignInErrorCode(value: unknown): value is GoogleSignInErrorCode {
  return (
    typeof value === "string" && (GOOGLE_SIGN_IN_ERROR_CODES as readonly string[]).includes(value)
  );
}

/** Motivo del 409 del ingreso con Google, o `null` si el error es otro. */
export function googleSignInErrorCode(error: unknown): GoogleSignInErrorCode | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body;
  if (!body || typeof body !== "object" || !("detail" in body)) return null;
  const detail = (body as { detail: unknown }).detail;
  if (!detail || typeof detail !== "object" || !("code" in detail)) return null;
  const code = (detail as { code: unknown }).code;
  return isGoogleSignInErrorCode(code) ? code : null;
}

/** Copy para cualquier error del ingreso con Google: nunca el texto crudo del backend. */
export function googleSignInErrorMessage(error: unknown): string {
  if (error instanceof GoogleSignInIncompleteError) {
    return error.accountLinked
      ? `${GOOGLE_ACCOUNT_LINKED_COPY} ${GOOGLE_SIGN_IN_INCOMPLETE_COPY}`
      : GOOGLE_SIGN_IN_INCOMPLETE_COPY;
  }
  const code = googleSignInErrorCode(error);
  if (code) return GOOGLE_SIGN_IN_CONFLICT_COPY[code];
  if (error instanceof ApiError) {
    return GOOGLE_SIGN_IN_STATUS_COPY[error.status] ?? GOOGLE_SIGN_IN_FALLBACK_COPY;
  }
  return GOOGLE_SIGN_IN_FALLBACK_COPY;
}
