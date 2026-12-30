# DATA-CONTRACTS.md — Endpoints `/v1/admin/*` + Zod

Contratos de datos del panel. Cada pantalla consume un endpoint `/v1/admin/*`
del backend FastAPI y valida la respuesta con un Zod schema antes de renderizar.

## Convenciones

- **Auth**: todos requieren `Authorization: Bearer <jwt admin>` + gate
  `require_admin` en el backend (carga `User`, chequea `is_admin`). El wire de
  obtención/baja del token (`/v1/auth/*`) vive en [`AUTH.md`](./AUTH.md). El
  contrato de auth es el **real** (`features/auth/schemas.ts`, snake_case);
  `@ynara/shared-schemas/auth` es **provisional y NO se usa acá**.
- **Range**: query `range ∈ {24h,7d,30d,90d}` (default `7d`) en todas salvo
  `/system`, `/serving`, `/invite-codes` y `/usage` (toma `days`).
- **Validación cliente**: `Schema.parse(await api.get<unknown>(...))` en el hook
  de cada feature. El `parse` es el **gate de privacidad**: el Zod omite todo lo
  no exponible (ver nota abajo).
- **Fechas**: ISO 8601 UTC.

> ⚠️ **Nota de privacidad (reglas #2/#4 + #3).** Estos contratos exponen
> **agregados** (`COUNT`/`GROUP BY`) y **metadata exponible**. **Nunca**:
> contenido descifrado de memoria (`content`/`summary`), `record_hash`,
> `target_id`, mensajes ni PII. La única excepción es `GET /v1/admin/people`: el nombre
> y el mail **ya tapado** (enmienda de ADR-017). Las omisiones se hacen en el **Zod
> schema** (no solo en el render) — si el backend devolviera un campo sensible,
> el schema no lo parsea y por lo tanto no llega a la UI. El backend, a su vez,
> hace `SELECT` solo de las columnas exponibles y **nunca descifra** memoria.

---

## Tipos base (comunes)

```ts
import { z } from "zod";
export const ModeId = z.enum(["productividad","estudio","bienestar","vida","memoria"]);
export const RangeId = z.enum(["24h","7d","30d","90d"]);
export const Delta = z.object({ pct: z.number(), direction: z.enum(["up","down","flat"]),
  previous: z.number().int().nonnegative().optional() }); // la cantidad del período anterior
export const TimePoint = z.object({ date: z.string(), value: z.number().int().nonnegative() });
```

---

## `GET /v1/admin/overview?range=7d`

```ts
export const AdminOverviewOut = z.object({
  kpis: z.object({
    usersTotal:  z.object({ value: z.number().int(), delta: Delta }),
    sessions:    z.object({ value: z.number().int(), delta: Delta, spark: z.array(z.number()) }),
    memories:    z.object({ value: z.number().int(), delta: Delta }), // suma de las 3 capas
    auditEvents: z.object({ value: z.number().int(), delta: Delta }),
  }),
  sessionsSeries: z.array(TimePoint),
  modeMix: z.array(z.object({ mode: ModeId, value: z.number().int() })),
  auditPreview: z.array(z.object({
    id: z.string().uuid(), createdAt: z.string(),
    operation: z.enum(["read","write","update","delete"]),
    targetLayer: z.enum(["semantic","episodic","procedural"]),
    originMode: ModeId.nullable(), sensitive: z.boolean(),
  })),
});
```

Backend: COUNT users; COUNT/serie de sessions por ventana; COUNT 3 capas; COUNT
audit en ventana (+ GROUP BY mode; LIMIT 6 desc para preview).

## `GET /v1/admin/users?range=7d`

```ts
export const AdminUsersOut = z.object({
  activity: z.object({
    dau: z.object({ value: z.number().int(), delta: Delta, spark: z.array(z.number()) }),
    wau: z.object({ value: z.number().int(), delta: Delta, spark: z.array(z.number()) }),
    mau: z.object({ value: z.number().int(), delta: Delta, spark: z.array(z.number()) }),
    isApproximate: z.literal(true), // proxy por sesiones (no hay last_active_at)
  }),
  heatmap: z.array(z.object({
    date: z.string(), count: z.number().int().nonnegative(),
    level: z.number().int().min(0).max(5),
  })),
  conversion: z.object({
    ephemeral: z.number().int(), registered: z.number().int(),
    conversionPct: z.number(), isEstimate: z.literal(true),
  }),
  signups: z.array(z.object({ date: z.string(), count: z.number().int() })),
  people: z.object({            // opcional: un backend viejo no lo manda
    total: count, new: count, previous_new: count,
    active: count, previous_active: count, active_series: z.array(TimePoint),
  }).optional(),
});
```

El panel usa `people`, `signups` y `heatmap`. `activity` y `conversion` siguen en el
contrato, pero ya no se muestran.

Backend: DAU/WAU/MAU = `COUNT(DISTINCT user_id)` sobre `sessions.started_at`
(rotulado approximate); heatmap = sesiones/día últimas 53 sem; conversion =
COUNT `is_ephemeral`; signups = COUNT `users.created_at`/día.

## `GET /v1/admin/people?range=7d&limit=50&offset=0`

```ts
export const Person = z.object({
  user_id: z.string().uuid(), display_name: z.string().nullable(),
  email_masked: z.string().includes("•••").nullable(), // sin tapar, el parse falla
  joined_at: z.string(), last_chat_at: z.string().nullable(),
  sign_in: z.array(z.enum(["password","google"])),
  onboarding_completed: z.boolean(), is_team: z.boolean(),
  plan: z.enum(["free","premium"]), premium_until: z.string().nullable(),
  chats: count, active_days: count,                 // del período
  cost_micros: count, cost_incomplete: z.boolean(), // del período
});
export const AdminPeopleOut = z.object({ total: count, items: z.array(Person) });
```

Primero, quien charló más recién. El mail se tapa en el **backend** (`so•••@gmail.com`): el
entero nunca viaja al panel, y un nombre que lo revelaría llega en `null`. Cada pedido deja
una fila en `admin_audit` con quién la pidió, sin datos de las personas.

## `GET /v1/admin/modes?range=7d`

```ts
export const AdminModesOut = z.object({
  total: z.number().int(),
  mix: z.array(z.object({ mode: ModeId, sessions: z.number().int(), pct: z.number() })),
  duration: z.array(z.object({
    mode: ModeId, avgMinutes: z.number(),
    closedSessions: z.number().int(), openSessions: z.number().int(),
  })),
});
```

Backend: GROUP BY `sessions.mode`; duración = `AVG(ended_at - started_at)` WHERE
`ended_at IS NOT NULL`, abiertas contadas aparte.

## `GET /v1/admin/moat?range=7d`

```ts
export const AdminMoatOut = z.object({
  counts: z.object({ semantic: z.number().int(), episodic: z.number().int(), procedural: z.number().int() }),
  deltas: z.object({ semantic: Delta, episodic: Delta, procedural: Delta }),
  growth: z.array(z.object({
    key: z.enum(["semantic","episodic","procedural"]), points: z.array(TimePoint),
  })),
  procedural: z.object({
    staleCount: z.number().int(), healthyCount: z.number().int(),
    confidenceBuckets: z.array(z.object({ range: z.string(), count: z.number().int() })),
  }),
  consolidation: z.object({
    backlog: z.number().int(),
    recentEpisodic: z.array(z.object({
      id: z.string().uuid(), occurredAt: z.string(), isSensitive: z.boolean(),
    })), // SOLO metadata: sin summary ni content
  }),
});
```

Backend: COUNT por tabla de memoria (**NUNCA** descifra `content`/`summary`);
growth = COUNT por `created_at`/día por capa; procedural = COUNT `stale` +
histograma de `confidence`; backlog = sesiones cerradas sin episodic
consolidado que todavía tienen turnos por resumir y terminaron en los últimos
7 días (las vacías y las más viejas se cierran sin episodio a propósito);
recentEpisodic = LIMIT por `occurred_at`, solo metadata.

## `GET /v1/admin/audit?range=7d&operation=&target_layer=&origin_mode=&origin_model_id=&sensitive=&limit=50&offset=0`

Este bloque espeja `features/audit/schemas.ts` tal cual, en `snake_case` como
viaja por la red (query params y payload).

```ts
export const AdminAuditRow = z.object({
  // ⚠️ SIN record_hash, SIN target_id — omitidos en el schema, no solo en render
  id: z.string().uuid(),
  created_at: z.string(),
  operation: z.enum(["read","write","update","delete"]),
  target_layer: z.enum(["semantic","episodic","procedural"]),
  origin_mode: ModeId.nullable(),
  origin_model: z.string().nullable(),    // enum de antes (gemma/qwen): solo filas viejas
  origin_model_id: z.string().nullable(), // id que informó el proveedor (ADR-028)
  origin_tool: z.string().nullable(),
  sensitive: z.boolean(),
});
export const AdminAuditPage = z.object({
  items: z.array(AdminAuditRow),
  total: z.number().int(),
  sensitive_pct: z.number(),
});
```

Backend: `SELECT` de los campos exponibles de `audit_log` WHERE filtros, ORDER
BY `created_at` DESC, LIMIT/OFFSET. **El `SELECT` no incluye `record_hash` ni
`target_id`.** `audit_log` es tabla sagrada (regla #3): el panel es read-only.

Modelo de origen: el filtro `origin_model_id` compara por igualdad exacta con el
id del modelo (hasta 200 caracteres), así que las filas viejas, que traen solo
`origin_model`, no matchean. El panel lo manda recortado y lo omite si queda
vacío (el backend responde 422 a un id vacío). La fila muestra
`origin_model_id` y, si no hay, cae a `origin_model`.

## `GET /v1/admin/system`

Este bloque copia `features/system/schemas.ts` tal cual, en snake_case como
viaja por la red.

```ts
const ServiceStatus = z.object({
  up: z.boolean(), latency_ms: z.number(), detail: z.string(), checked_at: z.string(),
});
export const AiBackend = z.enum(["fake","api"]);
export const AiStatus = z.enum(["ok","down","unconfigured"]);
export const SystemLlmProvider = z.object({
  name: z.string(),
  host: z.string(),
  models: z.array(z.object({ alias: z.string(), model_id: z.string() })),
  status: AiStatus,
  last_call: z.object({          // null sin registro; ausente con un backend viejo
    last_ok_at: z.string().nullable(), last_error_at: z.string().nullable(),
    last_error_kind: z.enum(["no_credit","auth","rate_limit","unavailable","other"]).nullable(),
  }).nullish(),
});
export const SystemEmbeddings = z.object({
  backend: AiBackend, host: z.string().nullable(), model: z.string(),
  dim: z.number().int(), status: AiStatus,
});
export const SystemAi = z.object({
  llm: z.object({ backend: AiBackend, providers: z.array(SystemLlmProvider) }),
  embeddings: SystemEmbeddings,
});
export const AdminSystemOut = z.object({
  guard: z.object({ active: z.boolean(), db_target: z.string(), is_prod_in_dev: z.boolean() }),
  services: z.object({ postgres: ServiceStatus, redis: ServiceStatus }),
  runtime: z.object({
    models: z.array(z.string()), modes: z.array(z.string()),
    schema_head: z.string(), build_version: z.string(),
  }),
  ai: SystemAi,
});
```

Backend: `SELECT 1` (Postgres+pgvector), PING Redis (`app.state.redis`), guard
`db_guard.guard_against_prod_db_in_dev`, modos del enum `Mode` y head de
Alembic. Sin queries de negocio, sin `range`.

El bloque `ai` (ADR-028) sale de la config y del health de cada cliente. Lleva un
proveedor por entrada de `LLM_PROVIDERS`, en su orden: el primero es el principal
y el resto, el respaldo. Con backend `fake` no se sondea a nadie y el estado es
`unconfigured`; con `api`, cada proveedor queda `ok` o `down` según responda su
health. De cada URL base llega solo el host (`null` en embeddings si no hay URL):
nunca la URL entera, el path ni la credencial.

`models` lleva los alias `agente` y `conversacional` y, si el proveedor las declara, las
claves opcionales de ADR-044 (un modo, `clasificador` o `consolidacion`): por eso `alias`
es un `string` libre.

`status` dice si el proveedor responde, no si queda saldo: eso sale de `last_call`, el
resultado de las últimas llamadas reales.

---

## `GET /v1/admin/usage?days=30`

Este bloque resume `features/usage/schemas.ts`, en snake_case como viaja por la red.
Los costos van en micro-USD (1 USD = 1.000.000); los días, `YYYY-MM-DD` en el huso de
la app (`America/Argentina/Buenos_Aires`).

```ts
const Spend = z.object({
  cost_micros: count,            // solo lo guardado
  estimated_calls: count,        // sin uso informado, modelo con precio
  estimated_cost_micros: count,  // lo que les cobra el tope diario; NO está sumado
  uncosted_calls: count,         // sin costo guardado ni estimado
});
export const UsageDayRow = Spend.extend({
  day, user_id: z.string().uuid(), model: z.string(), calls: count,
  model_priced: z.boolean(), plan: z.enum(["free","premium"]), // el plan de HOY
});
export const AdminUsageOut = z.object({
  days: z.number().int().positive(), since: day, today: day,
  monthly_budget_usd: z.number().positive(), // informativo: no corta nada
  month: Spend.extend({ start: day }),       // mes calendario, no depende de days
  rows: z.array(UsageDayRow),
});
```

Backend: filas de `llm_usage_daily` (`days` de 1 a 90) con el plan en la misma consulta.
El contrato completo, qué cuenta y qué no, en
[`ENDPOINTS.md`](../../backend/docs/ENDPOINTS.md). Los promedios y agrupados los calcula
el panel (`features/usage/summary.ts`). `user_id` es opaco: sin mail ni nombre.

---

## `/v1/admin/invite-codes` (registro por invitación, apagado por default)

La única superficie del panel que **escribe**, y solo sobre la tabla operativa
`invite_codes` (sin contenido de usuarios). Este bloque copia
`features/invites/schemas.ts`; el espejo es `app/schemas/invite_code.py`.

```ts
export const InviteCodeStatus = z.enum(["active","exhausted","expired","inactive"]);
export const InviteCodeOut = z.object({
  id: z.string(), code: z.string(),
  max_uses: z.number().int(), uses: z.number().int(), remaining: z.number().int(),
  is_active: z.boolean(), expires_at: z.string().nullable(), created_at: z.string(),
  status: InviteCodeStatus,
});
export const InviteCodeList = z.object({ items: z.array(InviteCodeOut) });
export const InviteCodeCreate = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{8,32}$/).optional(),
  max_uses: z.number().int().min(1).max(10_000),
  expires_at: z.string().datetime({ offset: true }) /* a futuro */ .optional(),
});
```

- `GET /v1/admin/invite-codes` → `InviteCodeList`, del más nuevo al más viejo (hasta
  500). Sin `range`: no es una métrica.
- `POST /v1/admin/invite-codes` con `InviteCodeCreate` → 201 `InviteCodeOut`. Sin
  `code`, el backend genera 10 caracteres al azar. 409 si el código ya existe; 422 si
  no valida (el Zod del alta corta antes con el mismo criterio).
- `DELETE /v1/admin/invite-codes/{id}` → 204. Baja lógica (`is_active=false`),
  idempotente y sin vuelta atrás desde el panel; 404 si el id no existe.

El `code` sí viaja: el operador lo necesita para repartirlo. No es PII ni contenido
de usuario, pero funciona como credencial de alta, así que no se loguea ni va al
`admin_audit`. `status` lo calcula el backend (la baja manda sobre el vencimiento, y
el vencimiento sobre el cupo).

---

## Dev sin backend (MSW)

En dev (`NEXT_PUBLIC_ENABLE_MOCKS=true`), `fixtures/handlers.ts` sirve estos
endpoints con datos deterministas (`fixtures/seed.ts` + un fixture por pantalla), con la
escala de producción y terminando hoy.
Cada handler devuelve el fixture **parseado por su propio Zod**, así el fixture
queda garantizado contra el contrato (y contra la nota de privacidad). El test
`admin-schemas.test.ts` parsea todos los fixtures con sus schemas en CI.
