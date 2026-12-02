import { ApiError } from "../../api";

/*
 * Errores del registro por invitación (apagado por default), compartidos web + mobile.
 *
 * Con `AUTH_INVITE_REQUIRED` prendido, `POST /v1/auth/register` responde 403 con
 * `{ detail: { code, message } }` cuando el código falta o no sirve. El copy lo elige
 * el cliente por `code` (el `message` del backend es solo un respaldo neutro), así las
 * dos apps dicen lo mismo.
 */

export const INVITE_ERROR_CODES = [
  "invite_required",
  "invite_invalid",
  "invite_exhausted",
  "invite_expired",
] as const;
export type InviteErrorCode = (typeof INVITE_ERROR_CODES)[number];

/** Mensaje accionable por motivo, en rioplatense. */
export const INVITE_ERROR_COPY: Record<InviteErrorCode, string> = {
  invite_required: "Necesitás un código de invitación para crear la cuenta.",
  invite_invalid: "Ese código de invitación no es válido. Revisalo y probá de nuevo.",
  invite_exhausted:
    "Ese código ya no tiene lugares libres. Pedile otro a quien te invitó. Si ya creaste la cuenta con él, iniciá sesión.",
  invite_expired: "Ese código de invitación venció. Pedile uno nuevo a quien te invitó.",
};

function isInviteErrorCode(value: unknown): value is InviteErrorCode {
  return typeof value === "string" && (INVITE_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Motivo del rechazo si el error es el 403 del registro por invitación; si no, `null`.
 * Cualquier otro error (409, 422, red) sigue su mapeo de siempre.
 */
export function inviteErrorCode(error: unknown): InviteErrorCode | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null;
  const body = error.body;
  if (!body || typeof body !== "object" || !("detail" in body)) return null;
  const detail = (body as { detail: unknown }).detail;
  if (!detail || typeof detail !== "object" || !("code" in detail)) return null;
  const code = (detail as { code: unknown }).code;
  return isInviteErrorCode(code) ? code : null;
}

/** Copy del rechazo por invitación, o `null` si el error no es ese 403. */
export function inviteErrorMessage(error: unknown): string | null {
  const code = inviteErrorCode(error);
  return code ? INVITE_ERROR_COPY[code] : null;
}
