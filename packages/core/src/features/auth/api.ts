import {
  type PasswordChallengeOut,
  PasswordChallengeOutSchema,
  type PasswordChangeRequest,
  type PasswordSetRequest,
  type UserOut,
  UserOutSchema,
} from "@ynara/shared-schemas";
import { api } from "../../api";
import { GoogleSignInIncompleteError } from "./google";
import {
  type GoogleTokenResponse,
  GoogleTokenResponseSchema,
  type TokenResponse,
  TokenResponseSchema,
} from "./schemas";

/*
 * Llamadas de auth contra el backend real, compartibles web + mobile (ADR-012).
 * `register`/`login` son las rutas crudas; `signUp`/`logIn` orquestan el par de
 * llamadas que cada flujo necesita. `signUp` devuelve una `AuthSession` para el
 * draft del onboarding; `logIn` devuelve un `LoginResult` (sesión + `UserOut`).
 *
 * Perímetro durante el onboarding: todavía no hay sesión en el user store (el
 * token vive en el draft), así que el cliente NO adjunta el Bearer solo.
 * `register`/`login` son públicos (`skipAuth`); `logIn` adjunta el Bearer
 * explícito a su `GET /v1/auth/me` (el token recién emitido).
 */

export type Credentials = { email: string; password: string };

/** Sesión resuelta: lo que el draft store del onboarding necesita para `setAuth`. */
export type AuthSession = { userId: string; token: string; refreshToken?: string | null };

/**
 * Resultado del login: la sesión + el **perfil completo** (`UserOut`) del usuario.
 * `logIn` ya pega a `/v1/auth/me`, así que devolvemos ese perfil para que el
 * caller pueda recuperar el estado de un usuario que YA onboardeó (G3b: login en
 * dispositivo nuevo → hidratar y saltar el onboarding) sin un segundo fetch.
 */
export type LoginResult = AuthSession & { user: UserOut };

/** Datos del alta: credenciales + nombre y código de invitación opcionales. */
export type SignupInput = Credentials & { displayName?: string; inviteCode?: string };

/**
 * `POST /v1/auth/register` — crea el user. No devuelve token (se pide aparte). El
 * backend responde el `UserOut` completo (`UserOut.model_validate`), así que se
 * parsea con `UserOutSchema` (la fuente canónica) en vez de un subset divergente.
 *
 * Registro por invitación (opcional): el `inviteCode` viaja como `invite_code` solo si trae algo (sin
 * espacios en los bordes). Si el backend lo exige y falta o no sirve, responde 403
 * con `detail.code`; ver `inviteErrorCode`.
 */
export async function register(input: SignupInput): Promise<UserOut> {
  const body: Record<string, unknown> = { email: input.email, password: input.password };
  if (input.displayName) body.display_name = input.displayName;
  const inviteCode = input.inviteCode?.trim();
  if (inviteCode) body.invite_code = inviteCode;
  const raw = await api.post<unknown>("/v1/auth/register", body, { skipAuth: true });
  return UserOutSchema.parse(raw);
}

/** `POST /v1/auth/token` — login con credenciales: access + refresh. */
export async function login(input: Credentials): Promise<TokenResponse> {
  const raw = await api.post<unknown>("/v1/auth/token", input, { skipAuth: true });
  return TokenResponseSchema.parse(raw);
}

/** Copy de `SignupLoginError`, igual en web y mobile. */
export const SIGNUP_LOGIN_FAILED_COPY =
  "Tu cuenta ya está creada, pero no pudimos iniciar sesión. Escribí tu contraseña y probá de nuevo.";

/**
 * El alta salió bien pero el login de después falló (por ejemplo, se cortó la red).
 *
 * La cuenta ya existe (y, si se exige invitación, el código ya gastó su uso): reintentar el
 * signup daría 409 o `invite_exhausted`. Por eso se distingue de los errores del alta,
 * para que la UI mande a iniciar sesión. El error original queda en `cause`.
 */
export class SignupLoginError extends Error {
  constructor(cause: unknown) {
    super("signup: la cuenta se creó pero el login falló", { cause });
    this.name = "SignupLoginError";
  }
}

/**
 * Signup: `register` + `token`. Devuelve la sesión lista para el draft.
 *
 * Si falla el `token` después de un alta exitosa, tira `SignupLoginError` (ver arriba).
 */
export async function signUp(input: SignupInput): Promise<AuthSession> {
  const user = await register(input);
  let token: TokenResponse;
  try {
    token = await login({ email: input.email, password: input.password });
  } catch (error) {
    throw new SignupLoginError(error);
  }
  return { userId: user.id, token: token.access_token, refreshToken: token.refresh_token };
}

/**
 * Login: `token` + `GET /v1/auth/me`. Devuelve la sesión + el `UserOut` completo.
 *
 * Parsea el `me` con `UserOutSchema` (incluye `preferences`/`retention`): G3b
 * necesita el perfil completo para recuperar el estado del usuario en un
 * dispositivo nuevo. El Bearer va explícito porque el user store todavía no tiene
 * sesión durante el onboarding.
 */
export async function logIn(input: Credentials): Promise<LoginResult> {
  const token = await login(input);
  const raw = await api.get<unknown>("/v1/auth/me", {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  const user = UserOutSchema.parse(raw);
  return { userId: user.id, token: token.access_token, refreshToken: token.refresh_token, user };
}

/** Resultado del ingreso con Google: el del login más si este ingreso unió la cuenta. */
export type GoogleLoginResult = LoginResult & { accountLinked: boolean };

/**
 * `POST /v1/auth/google` — entra con el ID token que devolvió Google (ADR-032 D1).
 *
 * El backend marca el token como usado antes de resolver la cuenta: después de cualquier
 * error hay que pedirle a Google una credencial nueva, nunca reintentar con esta.
 */
export async function googleSignIn(credential: string): Promise<GoogleTokenResponse> {
  const raw = await api.post<unknown>("/v1/auth/google", { credential }, { skipAuth: true });
  return GoogleTokenResponseSchema.parse(raw);
}

/**
 * Ingreso con Google: `google` + `GET /v1/auth/me`, igual que `logIn`. Devuelve la sesión,
 * el `UserOut` completo y `accountLinked`. El backend no dice si creó la cuenta: el caller
 * decide por `user.onboarding_completed`, como en el login.
 *
 * Si falla el `me`, tira `GoogleSignInIncompleteError` con `accountLinked`: el ingreso ya
 * tuvo efecto y una unión no se puede perder de vista.
 */
export async function logInWithGoogle(credential: string): Promise<GoogleLoginResult> {
  const token = await googleSignIn(credential);
  let user: UserOut;
  try {
    const raw = await api.get<unknown>("/v1/auth/me", {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    user = UserOutSchema.parse(raw);
  } catch (error) {
    throw new GoogleSignInIncompleteError(error, token.account_linked);
  }
  return {
    userId: user.id,
    token: token.access_token,
    refreshToken: token.refresh_token,
    user,
    accountLinked: token.account_linked,
  };
}

/** `POST /v1/auth/refresh` — rota el refresh token y devuelve un par nuevo. */
export async function refreshAuthToken(refreshToken: string): Promise<TokenResponse> {
  const raw = await api.post<unknown>(
    "/v1/auth/refresh",
    { refresh_token: refreshToken },
    { skipAuth: true },
  );
  return TokenResponseSchema.parse(raw);
}

/*
 * Contraseña y sesiones de la cuenta propia, con la sesión iniciada. Los tres devuelven un par
 * nuevo porque cortan todas las sesiones, también los tokens con los que se los pidió: hay que
 * guardar los nuevos antes de cualquier otro pedido (los hooks de `features/profile` lo hacen
 * con `saveTokens`).
 *
 * Errores (`ApiError`): 403 si la contraseña actual no coincide o la confirmación con Google no
 * sirve, 422 si la nueva no cumple las reglas o incluye el mail, 429 con `Retry-After`, y 503 si
 * el backend no pudo cortar las sesiones (no cambió nada).
 */

/** `POST /v1/auth/password/change` — cambia la contraseña. */
export async function changePassword(input: PasswordChangeRequest): Promise<TokenResponse> {
  const raw = await api.post<unknown>(
    "/v1/auth/password/change",
    { current_password: input.currentPassword, new_password: input.newPassword },
    { changesSession: true },
  );
  return TokenResponseSchema.parse(raw);
}

/**
 * `POST /v1/auth/password/set/challenge` — el `nonce` para pedirle a Google el ID token que
 * confirma `setPassword`. Vale 5 minutos y pedir otro reemplaza al anterior. Solo para una
 * cuenta sin contraseña unida a Google: las demás reciben 403.
 */
export async function requestPasswordChallenge(): Promise<PasswordChallengeOut> {
  const raw = await api.post<unknown>("/v1/auth/password/set/challenge", {});
  return PasswordChallengeOutSchema.parse(raw);
}

/**
 * `POST /v1/auth/password/set` — crea la contraseña de una cuenta que entra con Google. El token
 * de Google es de un solo uso: después de un error (menos un 422) hay que pedir otro desafío y
 * otra credencial.
 */
export async function setPassword(input: PasswordSetRequest): Promise<TokenResponse> {
  const raw = await api.post<unknown>(
    "/v1/auth/password/set",
    { google_credential: input.googleCredential, new_password: input.newPassword },
    { changesSession: true },
  );
  return TokenResponseSchema.parse(raw);
}

/**
 * `POST /v1/auth/sessions/revoke-others` — cierra la sesión en los otros dispositivos. Pide el
 * refresh vigente de esta sesión; si no sirve (ya rotó, es de otra), 403.
 */
export async function revokeOtherSessions(refreshToken: string): Promise<TokenResponse> {
  const raw = await api.post<unknown>(
    "/v1/auth/sessions/revoke-others",
    { refresh_token: refreshToken },
    { changesSession: true },
  );
  return TokenResponseSchema.parse(raw);
}

/**
 * `POST /v1/auth/logout` — revoca la sesión actual server-side.
 *
 * Con el Bearer del access token el backend revoca la FAMILIA entera (vía el claim
 * `sid`): el access actual y cualquier access/refresh hermano dejan de servir
 * aunque no hayan expirado. NO hace falta mandar el refresh token en el body: la
 * family-revocation por `sid` ya lo cubre.
 *
 * Best-effort por diseño: el caller la dispara fire-and-forget y limpia el estado
 * local igual si esto falla (sin revocación, el token expira solo). El token va
 * explícito porque el caller suele resetear el user store en el mismo tick.
 */
export async function logOut(token: string): Promise<void> {
  await api.post("/v1/auth/logout", {}, { headers: { Authorization: `Bearer ${token}` } });
}
