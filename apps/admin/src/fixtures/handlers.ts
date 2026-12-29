import { AdminPlanInSchema } from "@ynara/shared-schemas";
import { delay, HttpResponse, http } from "msw";
import { ModeId, RangeId } from "@/features/_shared/schemas";
import {
  type AuditFilterState,
  AuditOperation,
  AuditTargetLayer,
  EMPTY_AUDIT_FILTERS,
} from "@/features/audit/schemas";
import { MeOut, type MeOutT, TokenOut, type TokenOutT } from "@/features/auth/schemas";
import { InviteCodeCreate, type InviteCodeOutT } from "@/features/invites/schemas";
import type { PlaygroundInT } from "@/features/playground/schemas";
import { env } from "@/lib/env";
import type { RangeId as RangeIdStore } from "@/stores/range";
import { auditPage } from "./audit";
import { createdInviteFixture, invitesFixture } from "./invites";
import { moatFixture } from "./moat";
import { modesFixture } from "./modes";
import { overviewFixture } from "./overview";
import { playgroundAgentEcho, playgroundEcho, servingFixture } from "./playground";
import { systemFixture } from "./system";
import { usageFixture } from "./usage";
import { peopleFixture, usersFixture } from "./users";

/**
 * Handlers MSW de `/v1/admin/*` (blueprint §4.7 + §6 paso 8).
 *
 * Cada handler lee los query params (`range`, filtros de audit, `limit`/`offset`)
 * y devuelve el fixture **ya parseado por su Zod** (el parse vive dentro de cada
 * `*Fixture`/`auditPage`). Así el handler es la última garantía de que lo que
 * sale por la red cumple el contrato que el hook va a re-parsear.
 *
 * Los datos terminan hoy (`new Date()`); los tests llaman a los fixtures con su fecha fija.
 *
 * El panel desarrolla 100% sobre estos handlers hasta que existan los endpoints
 * reales; el gate de activación (solo dev + `NEXT_PUBLIC_ENABLE_MOCKS`) está en
 * `lib/env.ts#shouldEnableMocks` y se respeta en `app/providers.tsx`.
 *
 * Auth (`/v1/auth/*`) también se mockea acá para que el flujo login → dashboard
 * ande 100% en dev sin backend: el contrato es el REAL (`features/auth/schemas`),
 * así que cuando se baje MSW el front no cambia.
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

/** `TokenOut` fake del dev (parseado por su Zod, igual que el resto de fixtures). */
const DEV_TOKEN: TokenOutT = TokenOut.parse({
  access_token: "dev-admin-token",
  token_type: "bearer",
  refresh_token: null,
});

/** `UserOut` fake del operador en dev. `display_name` "Admin Dev". */
const DEV_ME: MeOutT = MeOut.parse({
  id: "00000000-0000-0000-0000-000000000001",
  email: "admin@ynara.app",
  display_name: "Admin Dev",
  onboarding_completed: true,
  retention_sensitive_days: 30,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

/** Lee `range` de la URL; cae a `7d` (default del panel) si falta o es inválido. */
function readRange(url: URL): RangeIdStore {
  const raw = url.searchParams.get("range");
  const parsed = RangeId.safeParse(raw);
  return parsed.success ? (parsed.data as RangeIdStore) : "7d";
}

/** Entero de query param con default y piso (evita `limit=0`/negativos raros). */
function readInt(url: URL, key: string, fallback: number, min = 0): number {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/**
 * Reconstruye `AuditFilterState` desde los query params (cada uno opcional). El
 * id de modelo se compara exacto, como en el backend; vacío = sin filtrar.
 */
function readAuditFilters(url: URL): AuditFilterState {
  const sp = url.searchParams;
  const op = AuditOperation.safeParse(sp.get("operation"));
  const layer = AuditTargetLayer.safeParse(sp.get("target_layer"));
  const mode = ModeId.safeParse(sp.get("origin_mode"));
  const sensitiveRaw = sp.get("sensitive");

  return {
    ...EMPTY_AUDIT_FILTERS,
    operation: op.success ? op.data : null,
    targetLayer: layer.success ? layer.data : null,
    originMode: mode.success ? mode.data : null,
    originModelId: sp.get("origin_model_id") || null,
    sensitive: sensitiveRaw === null ? null : sensitiveRaw === "true",
  };
}

/**
 * Códigos de invitación del dev: arrancan del fixture y el alta/baja los modifican en
 * memoria (por pestaña), así la pantalla se puede usar entera sin backend.
 */
let devInvites: InviteCodeOutT[] = invitesFixture().items;
let devInviteSeq = 0;

export const adminHandlers = [
  // ── Auth (`/v1/auth/*`) ─────────────────────────────────────────────────
  // POST /v1/auth/token  → TokenOut fake (login acepta cualquier credencial en dev).
  http.post(apiUrl("/v1/auth/token"), () => HttpResponse.json(DEV_TOKEN)),

  // POST /v1/auth/google  → mismo TokenOut fake (ingreso con Google en dev).
  http.post(apiUrl("/v1/auth/google"), () => HttpResponse.json(DEV_TOKEN)),

  // GET /v1/auth/me  → UserOut fake (identidad del operador en dev).
  http.get(apiUrl("/v1/auth/me"), () => HttpResponse.json(DEV_ME)),

  // POST /v1/auth/logout  → 204 (best-effort, sin body).
  http.post(apiUrl("/v1/auth/logout"), () => new HttpResponse(null, { status: 204 })),

  // ── Panel (`/v1/admin/*`) ───────────────────────────────────────────────
  // GET /v1/admin/overview?range=
  http.get(apiUrl("/v1/admin/overview"), ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json(overviewFixture(readRange(url), new Date()));
  }),

  // GET /v1/admin/users?range=
  http.get(apiUrl("/v1/admin/users"), ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json(usersFixture(readRange(url), new Date()));
  }),

  // GET /v1/admin/people?range=&limit=&offset=
  http.get(apiUrl("/v1/admin/people"), ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json(
      peopleFixture(readInt(url, "limit", 50, 1), readInt(url, "offset", 0), new Date()),
    );
  }),

  // GET /v1/admin/modes?range=
  http.get(apiUrl("/v1/admin/modes"), ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json(modesFixture(readRange(url)));
  }),

  // GET /v1/admin/moat?range=
  http.get(apiUrl("/v1/admin/moat"), ({ request }) => {
    const url = new URL(request.url);
    return HttpResponse.json(moatFixture(readRange(url), new Date()));
  }),

  // GET /v1/admin/audit?range=&operation=&target_layer=&origin_mode=&origin_model_id=&sensitive=&limit=&offset=
  http.get(apiUrl("/v1/admin/audit"), ({ request }) => {
    const url = new URL(request.url);
    const filters = readAuditFilters(url);
    const limit = readInt(url, "limit", 50, 1);
    const offset = readInt(url, "offset", 0, 0);
    return HttpResponse.json(auditPage(filters, limit, offset));
  }),

  // GET /v1/admin/system  (sin range: runtime/config)
  http.get(apiUrl("/v1/admin/system"), () => HttpResponse.json(systemFixture(new Date()))),

  // GET /v1/admin/usage?days=  (días calendario, no el range global)
  http.get(apiUrl("/v1/admin/usage"), ({ request }) =>
    HttpResponse.json(usageFixture(readInt(new URL(request.url), "days", 7, 1), new Date())),
  ),

  // GET /v1/admin/serving  (sin range: runtime/config) — backend "api" real.
  http.get(apiUrl("/v1/admin/serving"), () => HttpResponse.json(servingFixture())),

  // ── Códigos de invitación del registro ──────────────────────────────────
  // GET /v1/admin/invite-codes  → listado del más nuevo al más viejo.
  http.get(apiUrl("/v1/admin/invite-codes"), () => HttpResponse.json({ items: devInvites })),

  // POST /v1/admin/invite-codes  → 201 con el código; 422 si no valida; 409 si existe.
  http.post(apiUrl("/v1/admin/invite-codes"), async ({ request }) => {
    const parsed = InviteCodeCreate.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json({ detail: "datos inválidos" }, { status: 422 });
    }
    if (parsed.data.code && devInvites.some((invite) => invite.code === parsed.data.code)) {
      return HttpResponse.json({ detail: "ese código ya existe" }, { status: 409 });
    }
    devInviteSeq += 1;
    const created = createdInviteFixture(parsed.data, devInviteSeq);
    devInvites = [created, ...devInvites];
    return HttpResponse.json(created, { status: 201 });
  }),

  // DELETE /v1/admin/invite-codes/:id  → 204 (baja lógica, idempotente); 404 si no existe.
  http.delete(apiUrl("/v1/admin/invite-codes/:id"), ({ params }) => {
    const target = devInvites.find((invite) => invite.id === params.id);
    if (!target) return HttpResponse.json({ detail: "código inexistente" }, { status: 404 });
    devInvites = devInvites.map((invite) =>
      invite.id === target.id ? { ...invite, is_active: false, status: "inactive" } : invite,
    );
    return new HttpResponse(null, { status: 204 });
  }),

  // ── Planes (ADR-043) ────────────────────────────────────────────────────
  // PATCH /v1/admin/users/plan  → 200 con el plan que quedó; 422 si no valida; 404 si
  // no hay cuenta con ese mail (en dev, cualquier mail que empiece con "nadie").
  http.patch(apiUrl("/v1/admin/users/plan"), async ({ request }) => {
    const parsed = AdminPlanInSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json({ detail: "datos inválidos" }, { status: 422 });
    }
    if (parsed.data.email.startsWith("nadie")) {
      return HttpResponse.json(
        { detail: { code: "user_not_found", message: "No hay una cuenta con ese mail." } },
        { status: 404 },
      );
    }
    const { premium_until } = parsed.data;
    const premium = premium_until !== null && new Date(premium_until).getTime() > Date.now();
    return HttpResponse.json({ plan: premium ? "premium" : "free", premium_until });
  }),

  // POST /v1/admin/playground — eco determinista con latencia simulada.
  http.post(apiUrl("/v1/admin/playground"), async ({ request }) => {
    const body = (await request.json()) as PlaygroundInT;
    await delay(800); // simula la generación del modelo
    return HttpResponse.json(playgroundEcho(body));
  }),

  // POST /v1/admin/playground/agent — eco agente con 2 tool-calls de ejemplo
  // (calendar.create_event + reminder.set, result "not_wired"). Fase B del inspector.
  http.post(apiUrl("/v1/admin/playground/agent"), async ({ request }) => {
    const body = (await request.json()) as PlaygroundInT;
    await delay(1200); // simula el tool-loop (más lento que el probe crudo)
    return HttpResponse.json(playgroundAgentEcho(body));
  }),
];
