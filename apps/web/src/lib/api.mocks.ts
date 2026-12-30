import {
  type ApiErrorBody,
  AUTO_MODE,
  type AuthResponse,
  CHAT_SESSION_HEADER,
  type ChatRequestMode,
  ChatRequestSchema,
  type ChatResponse,
  LoginRequestSchema,
  type Mode,
  PasswordChangeRequestSchema,
  PasswordSetRequestSchema,
  RevokeOtherSessionsRequestSchema,
  SignupRequestSchema,
} from "@ynara/shared-schemas";
import { HttpResponse, http } from "msw";
import { agendaHandlers } from "@/features/agenda/mocks";
import { billingHandlers, billingMockSeed } from "@/features/billing/mocks";
import { cannedActions, cannedReply, isAgentMode } from "@/features/chat/constants";
import { voiceHandlers } from "@/features/chat/voiceMocks";
import { integrationsHandlers } from "@/features/integrations/mocks";
import { memoryHandlers, sampleMemoryRefs } from "@/features/memory/mocks";
import { getCurrentUser, profileHandlers, setMockSignInMethods } from "@/features/profile/mocks";
import { pushHandlers } from "@/features/push/mocks";
import { todayHandlers } from "@/features/today/mocks";
import { env } from "./env";
import { accountMockSeed } from "./mockAccount";
import { AVAILABLE_MODES } from "./modes";

// `mode: "auto"` (ADR-035): el mock no clasifica; responde Vida, el modo por
// defecto del backend cuando no hay pista ni respuesta del clasificador.
function answeredMode(mode: ChatRequestMode): Mode {
  return mode === AUTO_MODE ? "vida" : mode;
}

/**
 * Handlers MSW para los endpoints del backend.
 *
 * SHAPES PROVISIONALES — pendiente de acuerdo con backend.
 * Ver issue de contrato: https://github.com/bygama/Ynara/issues/6
 * TODO(@bygama): cuando el contrato se cierre, mirrorear estos
 * handlers contra los Pydantic finales en el mismo PR de schemas.
 *
 * Validación: usamos los Zod de `@ynara/shared-schemas` para que el
 * mock rechace lo mismo que rechazará el backend real.
 * Documentación MSW: https://mswjs.io/docs/
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

function errorResponse(body: ApiErrorBody, status: number) {
  return HttpResponse.json(body, { status });
}

/**
 * Login de mentira de una cuenta sin onboarding: un email que empieza con
 * `nuevo` (por ejemplo `nuevo@ejemplo.com`) recibe un token con esta marca y
 * `GET /v1/auth/me` responde `onboarding_completed: false`.
 */
export const NEW_ACCOUNT_EMAIL_PREFIX = "nuevo";
const NEW_ACCOUNT_TOKEN_PREFIX = "mock-token-nuevo-";
const NEW_ACCOUNT_ID = "0193f010-0000-7000-8000-0000000000aa";

/** La contraseña actual que el cambio de contraseña de mentira da por mala (403). */
export const WRONG_CURRENT_PASSWORD = "incorrecta";

/** Tokens nuevos de esta sesión, como los del cambio de contraseña y del cierre de las otras. */
function newSessionTokens() {
  return HttpResponse.json({
    access_token: `mock-token-${Date.now()}`,
    token_type: "bearer",
    refresh_token: `mock-refresh-${Date.now()}`,
  });
}

function googleForbidden() {
  return HttpResponse.json({ detail: "confirmacion con google invalida" }, { status: 403 });
}

/** El 422 de FastAPI con el campo en `loc`, sin el valor. */
function fieldError(field: string) {
  return HttpResponse.json(
    { detail: [{ type: "value_error", loc: ["body", field], msg: "valor inválido" }] },
    { status: 422 },
  );
}

export const handlers = [
  http.get(apiUrl("/v1/health"), () => HttpResponse.json({ ok: true, ts: Date.now() })),

  // ALIAS TEMPORAL del contrato PROVISIONAL camelCase (@ynara/shared-schemas:
  // {token, userId}). La web YA NO los usa (migró a register/token de core);
  // se dejan hasta retirar shared-schemas/auth. Ver bygama/Ynara#6.
  http.post(apiUrl("/v1/auth/signup"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = SignupRequestSchema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        400,
      );
    }
    const response: AuthResponse = {
      token: "mock-token-signup",
      userId: `mock-user-${Date.now()}`,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    };
    return HttpResponse.json(response);
  }),

  http.post(apiUrl("/v1/auth/login"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = LoginRequestSchema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        400,
      );
    }
    // Mock simple: cualquier login con shape válido pasa. Para simular
    // 401 desde devtools, cambiar este return manualmente.
    const response: AuthResponse = {
      token: "mock-token-login",
      userId: `mock-user-${Date.now()}`,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    };
    return HttpResponse.json(response);
  }),

  // Contrato REAL de auth (mirror de los Pydantic de apps/backend, rutas
  // /v1/auth/*). El AuthStep de la web usa signUp/logIn de @ynara/core, que
  // pegan a /register THEN /token (signup) y /token + /me (login). Estos
  // handlers espejan ese contrato para que dev-con-mocks siga andando.
  //
  // POST /v1/auth/register -> UserOut (SIN token; el token se pide aparte).
  http.post(apiUrl("/v1/auth/register"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = SignupRequestSchema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      // El backend (FastAPI) responde 422 a validación de request.
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        422,
      );
    }
    const now = new Date().toISOString();
    // Shape de UserOut (snake_case) que parsea UserOutSchema de core. El id va como
    // UUID porque ese schema lo exige: con otro formato el alta falla en el cliente.
    return HttpResponse.json(
      {
        id: crypto.randomUUID(),
        email: parsed.data.email,
        display_name: null,
        is_ephemeral: false,
        onboarding_completed: false,
        retention_sensitive_days: 180,
        created_at: now,
        updated_at: now,
      },
      { status: 201 },
    );
  }),

  // POST /v1/auth/token -> TokenOut (access + refresh, snake_case). Cualquier
  // par con shape válido pasa; para simular 401 cambiar este return a mano.
  http.post(apiUrl("/v1/auth/token"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = LoginRequestSchema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        422,
      );
    }
    // Shape de TokenOut que parsea TokenResponseSchema de core. El
    // refresh_token se devuelve poblado aunque la web hoy lo descarte. Un email
    // que empieza con `nuevo` entra como una cuenta sin onboarding (ver
    // `GET /v1/auth/me`): la marca viaja en el token, que es lo que ve `me`.
    const fresh = parsed.data.email.toLowerCase().startsWith(NEW_ACCOUNT_EMAIL_PREFIX);
    return HttpResponse.json({
      access_token: `${fresh ? NEW_ACCOUNT_TOKEN_PREFIX : "mock-token-"}${Date.now()}`,
      token_type: "bearer",
      refresh_token: `mock-refresh-${Date.now()}`,
    });
  }),

  // POST /v1/auth/google -> GoogleTokenOut (ADR-032 D1). El mock no verifica el ID token:
  // cualquier `credential` no vacío entra como una cuenta que no se unió.
  http.post(apiUrl("/v1/auth/google"), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as { credential?: unknown } | null;
    if (typeof json?.credential !== "string" || json.credential.length === 0) {
      return errorResponse({ error: "validation", detail: "credential inválido" }, 422);
    }
    return HttpResponse.json({
      access_token: `mock-token-${Date.now()}`,
      token_type: "bearer",
      refresh_token: `mock-refresh-${Date.now()}`,
      account_linked: false,
    });
  }),

  // POST /v1/auth/password/forgot -> 202 sin body, haya o no cuenta (ADR-034 D2).
  http.post(apiUrl("/v1/auth/password/forgot"), () => new HttpResponse(null, { status: 202 })),

  // POST /v1/auth/password/reset -> 204 con el código de prueba `ABCD-2345`; con otro, el
  // mismo 400 del backend (ADR-034 D4).
  http.post(apiUrl("/v1/auth/password/reset"), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as { code?: unknown } | null;
    const code =
      typeof json?.code === "string" ? json.code.replace(/[\s-]/g, "").toUpperCase() : "";
    if (code !== "ABCD2345") {
      return HttpResponse.json({ detail: "codigo invalido o vencido" }, { status: 400 });
    }
    return new HttpResponse(null, { status: 204 });
  }),

  // POST /v1/auth/password/change -> TokenOut. El mock no guarda contraseñas: toma cualquiera
  // como la actual menos `incorrecta`, que da el 403 del backend.
  http.post(apiUrl("/v1/auth/password/change"), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = PasswordChangeRequestSchema.safeParse({
      currentPassword: json?.current_password,
      newPassword: json?.new_password,
    });
    if (!parsed.success) {
      const current = parsed.error.issues[0]?.path[0] === "currentPassword";
      return fieldError(current ? "current_password" : "new_password");
    }
    if (!getCurrentUser().has_password || parsed.data.currentPassword === WRONG_CURRENT_PASSWORD) {
      return HttpResponse.json({ detail: "contrasena incorrecta" }, { status: 403 });
    }
    return newSessionTokens();
  }),

  // Crear la contraseña de una cuenta de Google: el desafío y la creación. El mock no verifica
  // el token de Google; una cuenta que ya tiene contraseña da el 403 del backend.
  http.post(apiUrl("/v1/auth/password/set/challenge"), () => {
    const user = getCurrentUser();
    if (user.has_password || !user.has_google) return googleForbidden();
    return HttpResponse.json({ nonce: `mock-nonce-${Date.now()}` });
  }),
  http.post(apiUrl("/v1/auth/password/set"), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = PasswordSetRequestSchema.safeParse({
      googleCredential: json?.google_credential,
      newPassword: json?.new_password,
    });
    if (!parsed.success) {
      const google = parsed.error.issues[0]?.path[0] === "googleCredential";
      return fieldError(google ? "google_credential" : "new_password");
    }
    const user = getCurrentUser();
    if (user.has_password || !user.has_google) return googleForbidden();
    setMockSignInMethods({ password: true, google: true });
    return newSessionTokens();
  }),

  // POST /v1/auth/sessions/revoke-others -> TokenOut para esta sesión. Pide su refresh token.
  http.post(apiUrl("/v1/auth/sessions/revoke-others"), async ({ request }) => {
    const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = RevokeOtherSessionsRequestSchema.safeParse({
      refreshToken: json?.refresh_token,
    });
    return parsed.success ? newSessionTokens() : fieldError("refresh_token");
  }),

  // GET /v1/auth/me -> UserOut. logIn de core lo llama (con el Bearer del
  // token recién emitido) para resolver el userId. Sin este handler el login
  // con mocks daría 404 tras /token. Devuelve el usuario del mock de perfil (el
  // mismo que modifica `PATCH /v1/users/me`): si no, los ajustes guardados
  // volverían atrás al recargar el perfil. Con el token de un email `nuevo…`, una
  // cuenta sin onboarding (para probar con MSW el login de alguien que no terminó
  // la bienvenida).
  http.get(apiUrl("/v1/auth/me"), ({ request }) => {
    const auth = request.headers.get("Authorization") ?? "";
    if (auth.includes(NEW_ACCOUNT_TOKEN_PREFIX)) {
      return HttpResponse.json({
        ...getCurrentUser(),
        id: NEW_ACCOUNT_ID,
        email: "nuevo@ynara.app",
        display_name: null,
        onboarding_completed: false,
        preferences: {},
      });
    }
    return HttpResponse.json(getCurrentUser());
  }),

  // GET /v1/modes (sin auth). `auto_mode_enabled` como el backend por defecto
  // (ADR-035 D7, apagado): el mock no ofrece «Automático».
  http.get(apiUrl("/v1/modes"), () =>
    HttpResponse.json({
      modes: AVAILABLE_MODES.map((id) => ({
        id,
        model: isAgentMode(id) ? "agente" : "conversacional",
        memory_layers: [],
        tools_enabled: [],
        tone: "",
      })),
      auto_mode_enabled: false,
    }),
  ),

  // POST /v1/chat (no-streaming). El streaming va aparte en /v1/chat/stream (W3).
  // Respuesta canned por modo; `actions` solo en los modos del alias agente
  // (productividad, memoria). El backend real es M9 — esto espeja el contrato
  // cerrado en #61.
  http.post(apiUrl("/v1/chat"), async ({ request }) => {
    const json = await request.json().catch(() => null);
    const parsed = ChatRequestSchema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      // El backend (FastAPI) responde 422 a validación de request.
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        422,
      );
    }

    const { text, session_id, new_session_id } = parsed.data;
    const mode = answeredMode(parsed.data.mode);
    const response: ChatResponse = {
      text: cannedReply(mode, text),
      actions: isAgentMode(mode) ? cannedActions(mode) : [],
      session_id: session_id ?? new_session_id ?? crypto.randomUUID(),
      finish_reason: "stop",
      mode,
    };
    return HttpResponse.json(response);
  }),

  // POST /v1/chat/stream (streaming SSE, W3). Pseudo-streamea la misma
  // respuesta canned del handler no-streaming, pero token a token: parte el
  // texto en ventanas chicas (~6 chars) emitidas como eventos `token`, y
  // cierra con un evento `done` (con `actions` solo en los modos del alias
  // agente). El wire sigue el contrato cerrado en #61 que consume
  // `createSseParser` (sse.ts).
  http.post(apiUrl("/v1/chat/stream"), async ({ request }) => {
    // El tope de hoy, sembrado (`ynara.billing.mock` → `chatLimit`): el 429 del backend.
    if (billingMockSeed().chatLimit) {
      return HttpResponse.json(
        {
          error: "daily_limit_reached",
          detail:
            "Llegaste al tope de uso de hoy. Vas a poder seguir charlando desde la medianoche (hora de Argentina).",
        },
        { status: 429, headers: { "Retry-After": "18000" } },
      );
    }
    const json = await request.json().catch(() => null);
    const parsed = ChatRequestSchema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      // El backend (FastAPI) responde 422 a validación de request, igual que
      // el handler no-streaming.
      return errorResponse(
        {
          error: "validation",
          detail: first?.message ?? "body inválido",
          field: first?.path[0] !== undefined ? String(first.path[0]) : undefined,
        },
        422,
      );
    }

    const { text, session_id, new_session_id } = parsed.data;
    const mode = answeredMode(parsed.data.mode);
    const reply = cannedReply(mode, text);
    const sessionId = session_id ?? new_session_id ?? crypto.randomUUID();
    const actions = isAgentMode(mode) ? cannedActions(mode) : [];

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Ventanas fijas de 6 chars: determinista (no usa timers ni random),
        // así si estos handlers se reusan en tests el output es estable.
        const WINDOW = 6;
        for (let i = 0; i < reply.length; i += WINDOW) {
          const delta = reply.slice(i, i + WINDOW);
          controller.enqueue(
            encoder.encode(`event: token\ndata: ${JSON.stringify({ delta })}\n\n`),
          );
        }
        // `memory_refs`: los recuerdos que el turno tuvo a mano (solo referencias).
        const done = {
          session_id: sessionId,
          actions,
          finish_reason: "stop",
          mode,
          memory_refs: sampleMemoryRefs(),
        };
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(done)}\n\n`));
        controller.close();
      },
    });

    return new HttpResponse(stream, {
      // Espejo de los headers del StreamingResponse real (apps/backend):
      // `Cache-Control: no-cache` evita que un proxy cachee el SSE y
      // `X-Accel-Buffering: no` desactiva el buffering de nginx, para que los
      // tokens lleguen en vivo y el mock sea byte-fiel a producción. La
      // sesión del turno, como el `done` (#634).
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
        [CHAT_SESSION_HEADER]: sessionId,
      },
    });
  }),

  // GET /v1/sessions -> SessionListPage ({ items, total }), la más reciente primero y
  // cortada en `limit`. La cuenta de demostración tiene tres charlas; una nueva
  // (`lib/mockAccount.ts`), ninguna: así el inicio del chat la saluda.
  http.get(apiUrl("/v1/sessions"), ({ request }) => {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || offset < 0) {
      return errorResponse({ error: "validation", detail: "limit u offset fuera de rango" }, 422);
    }
    const modes: Mode[] = ["productividad", "estudio", "vida"];
    const all =
      accountMockSeed() === "demo"
        ? modes.map((mode, i) => {
            const at = new Date(Date.now() - (i + 1) * 86_400_000).toISOString();
            return {
              id: `0193f0c0-0000-7000-8000-00000000000${i + 1}`,
              user_id: "0193f000-0000-7000-8000-000000000001",
              mode,
              started_at: at,
              ended_at: at,
              created_at: at,
              updated_at: at,
            };
          })
        : [];
    return HttpResponse.json({ items: all.slice(offset, offset + limit), total: all.length });
  }),

  // Voz (ADR-029): transcripción y síntesis. Handlers viven con el chat.
  ...voiceHandlers,

  // Perfil (PATCH /v1/users/me) — Fase G. Handlers viven con la feature. Ahí va
  // también `POST /v1/onboarding`, que cierra la bienvenida sobre el mismo usuario
  // de demo (ADR-026).
  ...profileHandlers,

  // Memoria — Fase C. Handlers + fixtures viven con la feature.
  ...memoryHandlers,

  // Hoy (tasks/suggestions/recap) — Fase E. PROVISIONAL: sin backend todavía.
  ...todayHandlers,

  // Agenda (eventos día/semana) — Fase F. PROVISIONAL: sin backend todavía.
  ...agendaHandlers,
  ...integrationsHandlers,

  // Avisos por Web Push: config, suscripciones y prueba.
  ...pushHandlers,

  // Planes (ADR-043): el plan, el pago (sin Mercado Pago), la vuelta y la baja.
  ...billingHandlers,
];
