# MODELS.md — Catálogo de modelos SQLAlchemy

> Por cada modelo: nombre, tabla, descripción, columnas, relaciones,
> índices, notas. Tablas sagradas marcadas con 🔴 (regla #3 de
> `AGENTS.md`).
>
> **Fuente de verdad de columnas y constraints**: `apps/backend/app/models/`.
> Esta doc explica el porqué; el código es el qué.

## Convenciones

- Tabla en snake_case plural (`semantic_memory` es singular por
  convención de la capa de memoria — no plural).
- PK siempre `id UUID DEFAULT gen_random_uuid()` (vía `UUIDPKMixin`).
- Timestamps `created_at`, `updated_at` con `TIMESTAMPTZ` y default
  `now()` (vía `TimestampMixin`). `audit_log` no usa `TimestampMixin`
  porque es inmutable post-creación (solo `created_at`).
- Soft delete: **no usar**. Borrado físico (regla del repo).
- FK con `ON DELETE CASCADE` cuando el dueño es claro (memoria pertenece
  al usuario), `ON DELETE SET NULL` para referencias opcionales
  (ej: `source_session_id`), `RESTRICT` cuando hay riesgo de huérfanos.
- Naming convention de constraints definida en `Base.metadata` —
  `ix_*` / `uq_*` / `ck_*` / `fk_*` / `pk_*`.
- Enums usan tipos PostgreSQL nativos (`native_enum=True`). El nombre
  del tipo se declara una sola vez por enum cross-tabla
  (ej: `mode_enum`); las tablas que lo reusan setean
  `create_type=False`.

## Enums compartidos

Viven en `apps/backend/app/enums.py`. Importan tanto modelos como
schemas Pydantic.

| Enum | Tipo PG | Valores | Uso |
|---|---|---|---|
| `Mode` | `mode_enum` | productividad, estudio, bienestar, vida, memoria | `sessions.mode`, `audit_log.origin_mode`, `calendar_events.mode`, `tasks.mode` |
| `MemoryLayer` | `memory_layer_enum` | semantic, episodic, procedural | `audit_log.target_layer` |
| `LlmModel` | `llm_model_enum` | gemma, qwen (nombres de antes de ADR-028: hoy los alias `conversacional` y `agente`) | `audit_log.origin_model`, solo en las filas viejas (el modelo va en `origin_model_id`) |
| `AuditOperation` | `audit_operation_enum` | read, write, update, delete | `audit_log.operation` |
| `TurnRole` | `turn_role_enum` | user, model | `conversation_turns.role` (dueño, único consumidor) |
| `EventStatus` | `event_status_enum` | confirmed, tentative, cancelled | `calendar_events.status` (dueño, único consumidor) |
| `TaskStatus` | `task_status_enum` | pending, done | `tasks.status` (dueño, único consumidor) |
| `TaskPriority` | `task_priority_enum` | normal, alta | `tasks.priority` (dueño, único consumidor) |
| `DevicePlatform` | `device_platform_enum` | ios, android, web | `device_tokens.platform` (dueño, único consumidor) |
| `ReminderStatus` | `reminder_status_enum` | pending, sent, cancelled, done | `reminders.status` (dueño, único consumidor) |
| `EventSource` | `event_source_enum` | ynara, google | `calendar_events.source` (dueño, único consumidor) |
| `GoogleCalendarLinkStatus` | `google_calendar_link_status_enum` | connected, revoked, error | `google_calendar_links.status` (dueño, único consumidor) |
| `SubscriptionProvider` | `subscription_provider_enum` | mercadopago | `subscriptions.provider` (dueño, único consumidor) |
| `SubscriptionStatus` | `subscription_status_enum` | pending, authorized, paused, cancelled | `subscriptions.status` (dueño, único consumidor) |

## Tablas sagradas 🔴

Cualquier cambio aquí requiere tests + **1 aprobación humana explícita**
(review formal en el PR, además del operador autor — regla #3 de
[`AGENTS.md`](../../../AGENTS.md)). El set sagrado son las 3 capas de la **memoria
cifrada** del moat (schema en
[`ADR-007`](../../../docs/architecture/adrs/ADR-007-memory-decay-retention-encryption.md))
más el **`audit_log` inmutable** — el mismo set que AGENTS §0 /
`app/models/{memory,audit}.py`. (`users` / `sessions` son operativas: review normal,
sin el gate extra.)

### 🔴 semantic_memory

Hechos persistentes sobre el usuario (preferencias estables, datos
biográficos, contexto duradero). **Solo el alias `agente` escribe**
(regla del producto). Lectura por los dos alias vía `search()` por
similitud.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed btree |
| `content` | BYTEA NOT NULL | Cifrado AES-256-GCM (key derivada por usuario, ver ADR-007 D3) |
| `content_embedding` | VECTOR(1024) NOT NULL | bge-m3, sin cifrar (necesario para pgvector) |
| `importance` | INTEGER | 0-100, nullable. Constraint: `importance IS NULL OR BETWEEN 0 AND 100` |
| `source_session_id` | UUID FK → sessions.id, ON DELETE SET NULL | Trazabilidad opcional |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Índices**:
- `ix_semantic_memory_user_id` (btree, por `user_id`) — queries por usuario. Naming convention: `ix_%(column_0_label)s` de `Base.metadata` → `ix_<tabla>_<columna>`.
- `ix_semantic_memory_content_embedding_hnsw` (HNSW, `vector_cosine_ops`) — búsqueda por similitud.

### 🔴 episodic_memory

Resúmenes de sesiones pasadas. Se generan **vía Celery al cerrar la
sesión**: el alias `agente` toma los mensajes de la sesión + embedding
del resumen.
1-a-1 con `sessions` (constraint UNIQUE sobre `session_id`).

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed |
| `session_id` | UUID FK → sessions.id, ON DELETE CASCADE | UNIQUE |
| `summary` | BYTEA NOT NULL | Cifrado AES-256-GCM |
| `summary_embedding` | VECTOR(1024) NOT NULL | bge-m3 |
| `is_sensitive` | BOOLEAN NOT NULL DEFAULT false | `true` para modo Bienestar |
| `retention_days` | INTEGER NOT NULL DEFAULT 365 | 180 cuando `is_sensitive=true` (configurable por usuario, ver ADR-007 D2) |
| `occurred_at` | TIMESTAMPTZ NOT NULL | Cuando ocurrió la sesión, no cuando se persistió |
| `topics` | JSONB NOT NULL DEFAULT '{}' | Metadata: tópicos, duración, modo |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Constraints**:
- `retention_days_range`: `retention_days BETWEEN 1 AND 3650`.
- `retention_days_sensitive_cap`: `(is_sensitive = false) OR (retention_days BETWEEN 1 AND 365)` — cap a 12 meses cuando `is_sensitive=true` (ADR-007 D2).

**Índices**:
- `ix_episodic_memory_user_id` (btree, por `user_id`).
- `ix_episodic_memory_summary_embedding_hnsw` (HNSW sobre embedding).

### 🔴 procedural_memory

Preferencias y patrones del usuario. JSONB plain — son preferencias no
sensibles por diseño (ej: `{"voseo": true, "pomodoro_minutes": 25}`).
Decay exponencial sobre `confidence`; worker Celery diario aplica
`confidence *= 0.9` cada `decay_interval_days` desde
`last_reinforced_at`.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed |
| `key` | VARCHAR(120) NOT NULL | UNIQUE con `user_id` |
| `value` | JSONB NOT NULL | Plain, sin cifrar |
| `confidence` | DOUBLE PRECISION NOT NULL DEFAULT 1.0 | 0-1, decay aplica desde `last_reinforced_at` (`sa.Float()` genera `double precision` en Postgres) |
| `last_reinforced_at` | TIMESTAMPTZ NOT NULL DEFAULT now() | Resetea con cada `upsert` del mismo key |
| `stale` | BOOLEAN NOT NULL DEFAULT false | `true` cuando `confidence < 0.3`. El router no inyecta automáticamente entradas stale; el agente decide si preguntar al usuario |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Constraint**:
- `UNIQUE (user_id, key)` — un patrón por usuario.
- `confidence BETWEEN 0 AND 1`.

**Borrado físico**: cuando `confidence < 0.1` y `last_reinforced_at > 90 días` (worker periódico). Ver ADR-007 D1.

### 🔴 audit_log

Sagrada por **inmutabilidad / integridad de auditoría** (regla #3), no por cifrado:
no es una tabla del moat ADR-007 (guarda metadata + hash, sin contenido en claro).

Registro inmutable de operaciones sobre memoria. **Se escribe** (issue
#158): la consolidación (`app/llm/memory_engine.apply_ops` vía
`app/memory/audit.AuditStore`) inserta **una fila por op de memoria
consolidada** que cambia el estado (ADD/UPDATE/DELETE sobre semantic o
procedural; NOOP y ops skippeadas no auditan). La fila guarda solo
metadata + un `record_hash` SHA-256 del contenido/identificador
afectado, **nunca el contenido en claro** (regla #4): el hash es
unidireccional, así que cero PII llega a la tabla de auditoría. El
**formato canónico** del `record_hash` (incluido el payload procedural
`(key, value)` con `sort_keys`) vive en `app/memory/hashing.py`
(`compute_record_hash` + `procedural_hash_payload`, funciones puras de
solo stdlib): es la **sede única**, importada tanto por la consolidación
(`apply_ops`) como por las mutaciones por endpoint.
Además, las **mutaciones por endpoint** (`PATCH`/`DELETE`/`wipe` en
`/v1/memory`, issue #161) escriben una fila por operación efectiva, en la
**misma** transacción del request. Las filas de consolidación van
`sensitive=false` (`apply_ops` no toca episódica); en las mutaciones por
endpoint, un `DELETE` sobre episódica va `sensitive=true` (conservador, sin
descifrar el `summary`). La escritura es siempre atómica con la op que audita
(mismo `commit`). Dos vías de eliminación:

1. **Temporal (worker)**: 24 meses por worker periódico de Celery —
   retention normal para usuarios activos (`docs/product/MEMORY.md`).
2. **Cascada al borrar usuario** (`ON DELETE CASCADE` en
   `user_id`): cuando un usuario ejecuta `DELETE /v1/memory` o
   elimina su cuenta, su audit log también se borra. Decisión de
   producto: **privacidad > compliance forense**. Cumple "derecho
   al olvido" alineado con regla #4 (datos del usuario nunca quedan
   colgados). Si en V2 hace falta audit anonimizado por compliance,
   evaluar `ON DELETE SET NULL` + `user_id NULL`.

No usa `TimestampMixin` — una vez creada, una entrada no se modifica. La
inmutabilidad se enforcea **a nivel DB**: el trigger `trg_audit_log_block_update`
(BEFORE UPDATE, función `ynara_audit_log_block_update`, migración `20260602_1015`)
aborta cualquier UPDATE con una EXCEPTION (SQLSTATE 23514), aunque el SQL venga por
fuera del ORM. Solo se bloquea UPDATE: el DELETE queda permitido a propósito (cascade
GDPR + worker de retention).

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed |
| `operation` | `audit_operation_enum` NOT NULL | read / write / update / delete |
| `target_layer` | `memory_layer_enum` NOT NULL | Qué capa de memoria se tocó |
| `target_id` | UUID | Nullable (para operaciones sobre toda la capa, ej `DELETE /v1/memory`) |
| `origin_model` | `llm_model_enum` | gemma / qwen, nullable. Legado: lo traen solo las filas de antes de la migración `6a5be12eb0fd`, cuando la consolidación (alias `agente`) escribía `qwen`. Desde esa migración los escritores lo dejan en NULL y el modelo va en `origin_model_id`. La columna y el enum quedan: quitarlos o renombrar valores es una migración de tabla sagrada (regla #3) |
| `origin_model_id` | VARCHAR(200) | Id de texto del modelo que originó la op, tal como lo informó el proveedor (ADR-028), o el alias si el cliente no informa uno (el fake). Con la clave `consolidacion` declarada (ADR-044) guarda ese nombre y no el id, que delataría los recuerdos de salud. Lo escribe la consolidación (semántica/procedural por turno y episódica al cerrar la sesión). Nullable: NULL en las operaciones del usuario directo, en el seed del onboarding y en las filas de antes de `6a5be12eb0fd` (sin backfill: el trigger bloquea el UPDATE). `AuditStore.record` rechaza un id vacío, con espacios en los bordes, con caracteres no imprimibles o de más de 200 |
| `origin_mode` | `mode_enum` | Modo activo cuando ocurrió, nullable |
| `origin_tool` | VARCHAR(80) | Nombre de la tool si la operación vino de tool-call, nullable |
| `record_hash` | VARCHAR(64) NOT NULL | SHA-256 hex del contenido afectado (texto plano antes de cifrar). CHECK constraint `record_hash ~ '^[0-9a-f]{64}$'` enforce el formato a nivel DB |
| `sensitive` | BOOLEAN NOT NULL DEFAULT false | `true` para ops sobre episódica con `is_sensitive=true` |
| `created_at` | TIMESTAMPTZ NOT NULL DEFAULT now() | Indexed (queries por rango temporal) |

## Tablas operativas

### users

Usuario de Ynara. Auth JWT implementada (`app/core/security.py`:
`create_access_token`, `verify_access_token`, `create_refresh_token`,
`verify_token`, `hash_password`, `verify_password`). Endpoints activos:
`/v1/auth/register`, `/v1/auth/token`, `/v1/auth/me`, `/v1/auth/refresh`,
`/v1/auth/logout`. Refresh/logout implementados (#63): POST
`/v1/auth/refresh` (rotación single-use con reuse-detection a nivel
familia/`sid`, retry-safe — #142) + POST `/v1/auth/logout` (revoca la
familia entera vía `sid` + blocklist por `jti` — #142).

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `email` | VARCHAR(254) UNIQUE | Nullable hasta que auth real esté implementada (ephemeral users no tienen email) |
| `password_hash` | VARCHAR(255) | Nullable hasta auth real |
| `google_sub` | VARCHAR(255) UNIQUE | `sub` del ID token de Google (ADR-032 D2). NULL en las cuentas de mail y contraseña. Agregada en la migración `20261202_1200_users_google_sub_session_epoch` |
| `session_epoch` | INTEGER NOT NULL DEFAULT 0 | Época de sesión (ADR-032 D5): los JWT la llevan en el claim `sep`; subirla corta todas las sesiones anteriores. Agregada en la migración `20261202_1200_users_google_sub_session_epoch` |
| `display_name` | VARCHAR(40) | Nullable hasta que onboarding lo capture |
| `is_ephemeral` | BOOLEAN NOT NULL DEFAULT false | Modo "probar sin cuenta" |
| `onboarding_completed` | BOOLEAN NOT NULL DEFAULT false | Setea el frontend al final del onboarding |
| `is_admin` | BOOLEAN NOT NULL DEFAULT false | Gate del panel admin interno (`/v1/admin/*`). `server_default=false` para no romper filas existentes. Bootstrap inicial (antes de poblar la columna) vía `ADMIN_BOOTSTRAP_IDS` en `get_current_admin`; esta flag es la fuente de verdad persistente. Agregada en la migración `20260619_1200_add_is_admin_and_admin_audit` |
| `time_zone` | VARCHAR(64) NOT NULL DEFAULT 'UTC' | Huso horario IANA del usuario (p.ej. `America/Argentina/Buenos_Aires`). `server_default='UTC'` para no romper filas existentes (sin backfill). Lo usa el preámbulo de fecha/hora del chat (resolver fechas relativas en SU huso) y el dashboard "Hoy" (recap del día local). Validación IANA en el boundary Pydantic (`validate_iana_tz`), no a nivel DB; si al leerlo el servidor no lo reconoce, se usa el de la app (`tz_or_app`). Agregada en la migración `20260625_1000_users_time_zone` |
| `retention_sensitive_days` | INTEGER NOT NULL DEFAULT 180 | TTL configurable por usuario para episódica con `is_sensitive=true`. Rango 30-365 (constraint) |
| `premium_until` | TIMESTAMPTZ | Plan Premium (ADR-043): la cuenta es Premium mientras `premium_until > now()`; NULL o una fecha pasada es la gratuita. Lo extiende un cobro de Mercado Pago (`apply_preapproval`, nunca lo acorta) o lo pone el admin (`PATCH /v1/admin/users/plan`). Agregada en la migración `20261216_1300_users_premium_until_subscriptions` |
| `preferences` | JSONB NOT NULL DEFAULT `'{}'` | Ajustes **operativos** de la cuenta (no memoria): las claves de abajo. Agregada en la migración `20260628_1200_users_preferences` |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Constraint**: `retention_sensitive_days BETWEEN 30 AND 365`.

**Claves de `preferences`** (todas opcionales: una cuenta nueva tiene `{}`). La forma la
fija Pydantic, no el SQL: el onboarding escribe las dos primeras y `PATCH /v1/users/me`
(`PreferencesPatch`, `extra=forbid`) mergea el resto, sin pisar lo que no manda. Las dos
escrituras toman la fila con `FOR UPDATE`.

| Clave | Valores | La escribe | La usa |
|---|---|---|---|
| `interested_modes` | lista de `Mode` (≥ 1) | `POST /v1/onboarding` | `/v1/suggestions` (orden de los modos) |
| `a11y.text_size` | `sm` / `md` / `lg` | onboarding y `PATCH` (campo por campo) | el front |
| `a11y.high_contrast` | bool | onboarding y `PATCH` | el front |
| `a11y.motion` | `auto` / `reduce` / `normal` | onboarding y `PATCH` | el front |
| `theme` | `light` / `dark` / `system` | `PATCH` | el front (Marfil, Noche o el del sistema) |
| `hands_free` | bool | `PATCH` | el front (volver a escuchar después de responder) |
| `speak_replies` | bool | `PATCH` | el front (leer las respuestas del chat) |
| `voice_speed` | número 0.8–1.3 | `PATCH` | `POST /v1/voice/speech` (acotada otra vez al leerla) |
| `memory_paused` | bool | `PATCH` | `/v1/chat` y `/v1/chat/stream`: sin `consolidate_turn` y con `memory.add` / `memory.update` en pausa |
| `notify_reminders` | bool (ausente = `true`) | `PATCH` | `dispatch_due_reminders`: con `false` no manda el aviso del recordatorio (ADR-042) |
| `notify_events` | bool (ausente = `true`) | `PATCH` | `dispatch_event_alerts`: con `false` no avisa antes de un evento |
| `notify_daily` | bool (ausente = `true`) | `PATCH` | `dispatch_daily_brief`: con `false` no manda «Tu día» |
| `notify_events_lead_min` | `5` / `10` / `15` / `30` / `60` (ausente = `10`) | `PATCH` | `dispatch_event_alerts`: cuántos minutos antes avisa |
| `notify_daily_time` | `"HH:MM"`, de `05:00` a `11:55` cada 5 minutos (ausente = `08:30`) | `PATCH` | `dispatch_daily_brief`: desde qué hora local manda «Tu día» |

Un `PATCH` de `a11y` sobre una cuenta sin `a11y` lo completa con `md` / `false` / `auto`:
el front valida los tres campos juntos.

### sessions

Una sesión es una conversación contigua de un usuario en un modo fijo.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed |
| `mode` | `mode_enum` NOT NULL | Inmutable post-creación (un modo por sesión) |
| `started_at` | TIMESTAMPTZ NOT NULL DEFAULT now() | |
| `ended_at` | TIMESTAMPTZ | NULL hasta que se cierre |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Relación con `episodic_memory`**: 1-a-1 (UNIQUE en `episodic_memory.session_id`).
Al cerrar la sesión, un worker Celery genera la entrada episódica.

### conversation_turns

**OPERATIVA**, no sagrada (sin 🔴): buffer **transitorio** de los turnos crudos
(user/modelo) de una sesión. Es la **fuente** que el worker episódico
(`consolidate_session`, issue #209) lee al cerrar la sesión para resumir y
persistir en `episodic_memory` (sagrada), y que luego **purga**
(`ConversationTurnStore.purge_session`): retención **efímera**, no almacenamiento
de largo plazo. El resumen consolidado vive en `episodic_memory`; los turnos
crudos se borran tras consolidar, y también con el borrado total de memoria
(`POST /v1/memory/wipe`), para que el cierre de una sesión abierta no resuma lo
dicho antes de borrar. Los de una sesión cerrada que no se consolidó (cerrada con
más de 7 días, o con la consolidación fallida) los borra el beat diario
`purge_stale_turns` (`app/workflows/turn_retention.py`) 8 días después de su
`ended_at` (que, si la cerró el beat de inactividad, es su última actividad): el límite
para consolidarla más un día de margen para los reintentos en curso.

Aun siendo operativa, el `content` viaja **cifrado AES-256-GCM per-user** (regla
#4: cero PII en claro en la DB) — exactamente como `semantic_memory.content` /
`episodic_memory.summary`. El cifrado lo hace el store
(`app/memory/conversation_turns.py`), no el modelo. Se escribe en `/v1/chat` y
`/v1/chat/stream` (vía `ChatService.run_turn`), en la **misma** transacción que la
`ChatSession` (turnos + sesión atómicos); no se persiste si el turno degradó.

**Marca de consolidación** (idempotencia de `consolidate_turn`): el `content` de un
turno no se edita nunca, así que `updated_at` nace igual a `created_at`. El chat
encola la consolidación semántica con el `seq` del turno del usuario y el worker, en
la **misma** transacción que escribe la memoria, pisa el `updated_at` de ese turno con
`clock_timestamp()` (`app/workflows/_turn_marker.py`, con `SELECT ... FOR UPDATE`). Una
re-entrega o un reintento del mensaje que encuentra `updated_at != created_at` no
vuelve a escribir hechos ni auditoría. Si la fila ya no está (el cierre de la sesión
purgó los turnos) se consolida igual, sin marca: saltearla perdería el turno. Usa una
columna que ya existía: sin migración.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | (cubierto por el índice compuesto, ver abajo) |
| `session_id` | UUID FK → sessions.id, ON DELETE CASCADE | (cubierto por el UNIQUE y el índice compuesto) |
| `role` | `turn_role_enum` NOT NULL | `user` o `model` |
| `content` | BYTEA NOT NULL | Cifrado AES-256-GCM (key derivada por usuario, ADR-007 D3) |
| `seq` | INTEGER NOT NULL | Orden monotónico por sesión (0 = primer turno user, 1 = primera respuesta model, ...). Nunca se reusa: un `drop_last_turns` del chat deja huecos |
| `actions` | JSONB NULL | Solo en el turno `model` que llamó tools con efecto: lista de `TurnAction` (`name`, `status` ok/error/confirmation_required/not_wired, `code` del error, `id` opaco de la fila, `effect` created/changed/unchanged/deleted). En claro porque no lleva contenido (ni títulos ni horarios). Vuelve al historial del modelo como una línea al final de su texto (`app/services/turn_actions.py`); nunca sale a un cliente ni al export. Migración `20261208_1200_conversation_turns_actions` |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin. En el turno `user`, `updated_at != created_at` marca que ya se consolidó (ver arriba) |

**Constraint**:
- `UNIQUE (session_id, seq)` — un turno por posición en la sesión (idempotencia de orden).

**Índices**:
- `ix_conversation_turns_user_id_session_id_seq` (btree compuesto, `(user_id, session_id, seq)`) —
  **único** índice de la tabla, matchea el patrón real de queries del store: todas filtran por
  `user_id` Y `session_id` (`next_seq`, `list_for_session`, `purge_session`) y ordenan por `seq`.
  También lo usa la marca de consolidación (`claim_turn`), que busca `(user_id, session_id, seq)`.
  Su prefijo `(user_id)` cubre el cascade-delete por usuario; el índice implícito del
  `UNIQUE (session_id, seq)` cubre el acceso por sesión. Reemplaza los 3 índices parciales
  originales (`ix_..._user_id`, `ix_..._session_id`, `ix_..._session_id_seq`), eliminados en la
  migración `20260615_0200_drop_redundant_conversation_turns_indexes`.

### admin_audit

**OPERATIVA**, no sagrada (sin 🔴): registra las acciones que un **operador** (admin)
ejecuta sobre el panel interno (`/v1/admin/*`). **No es `audit_log`** (sagrada,
inmutable, audita operaciones sobre la **memoria cifrada** del usuario): `admin_audit`
audita actividad del operador, no contenido del moat. Modelo en
`app/models/admin_audit.py` (`UUIDPKMixin` + `TimestampMixin`). Agregada en la migración
`20260619_1200_add_is_admin_and_admin_audit`.

Privacidad (regla #4): `admin_id` es un UUID opaco (no PII); `meta` (JSONB) lleva
contexto liviano de la acción, **nunca** contenido de memoria descifrado ni PII del
usuario observado. La columna se llama `meta` y no `metadata` porque `metadata` choca
con el atributo reservado de la declarative base de SQLAlchemy.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `admin_id` | UUID FK → users.id, ON DELETE CASCADE | indexed; al borrar el admin se borra su rastro |
| `action` | VARCHAR(80) NOT NULL | Nombre de la acción del panel |
| `target_type` | VARCHAR(40) | Tipo del objeto afectado, nullable |
| `target_id` | UUID | Id opaco del objeto afectado, nullable |
| `meta` | JSONB NOT NULL DEFAULT '{}' | Contexto liviano (sin PII / sin contenido descifrado) |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Índice**:
- `ix_admin_audit_admin_id` (btree, por `admin_id`) — queries por admin + cascade-delete.

### calendar_events

**OPERATIVA**, no sagrada (sin 🔴): eventos de agenda del usuario que web + mobile
consumen vía `/v1/events` (dominio Agenda, ADR-023). Modelo canónico
iCalendar/RFC 5545 aterrizado al stack: `start_at` (instante con offset) +
`duration_min` (el fin es **derivado**, una sola fuente de verdad como `Task`), más
los campos de calendario v2 (`time_zone` / `all_day` / `recurrence`) para soportar
huso real, día completo y recurrencia. El shape espeja
`packages/shared-schemas/src/agenda.ts` ("Pydantic gana, Zod sigue"). Modelo en
`app/models/calendar_event.py` (`UUIDPKMixin` + `TimestampMixin`). Agregada en la
migración `20260622_1200_calendar_events_table`.

**Invariante (ADR-023, `recurrenceNeedsTimeZone` en `agenda.ts`)**: un evento con
`recurrence` no vacía DEBE traer `time_zone` (si no el recurrente se corre en los
cambios de DST). Se enforcea en los schemas Pydantic (`EventCreate` /
`CalendarEventOut`) y en el router sobre el estado mergeado de un `PATCH`, **no** a
nivel DB. Se guarda como array de texto y se devuelve tal cual: la
API no la expande (lo hace el cliente), y los avisos sí (`app/core/recurrence.py`, ADR-042).

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed btree |
| `title` | VARCHAR NOT NULL | Título del bloque (min 1 en el schema) |
| `start_at` | TIMESTAMPTZ NOT NULL | Inicio del bloque (instante con offset). Indexed (el front ordena/filtra por inicio) |
| `duration_min` | INTEGER NOT NULL | Duración en minutos (> 0 en el schema). El fin es derivado (`start_at + duration_min`); > 1440 cruza días (multi-día) |
| `mode` | `mode_enum` | Modo al que pertenece (tint), nullable si es transversal. Reusa `mode_enum` (`create_type=False`) |
| `status` | `event_status_enum` NOT NULL | confirmed / tentative / cancelled. Arranca `confirmed` |
| `location` | VARCHAR | Nota / lugar opcional (subtítulo del bloque), nullable |
| `time_zone` | VARCHAR | Huso IANA del wall-clock, nullable. **Requerido** si hay `recurrence` (invariante de schema, no de DB) |
| `all_day` | BOOLEAN NOT NULL DEFAULT false | Día completo (fecha sin hora) |
| `recurrence` | TEXT[] | Líneas RFC 5545 (`RRULE`/`RDATE`/`EXDATE`), nullable. `null`/`[]` = evento único |
| `source` | `event_source_enum` NOT NULL DEFAULT 'ynara' | Origen (ADR-041): `ynara` = propio y editable; `google` = importado de Google Calendar, **de solo lectura** (`PATCH`/`DELETE` → 409 `event_read_only`). Agregada en `20261213_1200_google_calendar_links_event_source` |
| `external_id` | VARCHAR | Id del evento en Google, nullable (solo con `source = 'google'`) |
| `notes` | TEXT | Notas de la persona, nullable (máx. 4000 en el schema). Agregada en `20261229_1400_calendar_events_notes_meeting_url` |
| `meeting_url` | VARCHAR(2048) | Enlace de la reunión, nullable. El schema solo acepta `http`/`https`. Misma migración. `notes` y `meeting_url` quedan en `null` en los eventos de Google y no van al modelo: las tools `calendar.*` no los reciben ni los devuelven |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Índices**:
- `ix_calendar_events_user_id` (btree, por `user_id`) — queries por usuario + cascade-delete.
- `ix_calendar_events_start_at` (btree, por `start_at`) — orden/filtro por inicio del listado.
- `uq_calendar_events_user_external_google` (btree **único parcial**, `(user_id, external_id) WHERE source = 'google'`) — la clave del upsert de la sincronización con Google; los eventos de Ynara no lo pagan.

### google_calendar_links

**OPERATIVA**, no sagrada (ADR-041): la conexión de una persona con su Google Calendar,
1:1 con `users` (`user_id` es PK y FK con `ON DELETE CASCADE`, así borrar la cuenta la
borra). Modelo en `app/models/google_calendar_link.py` (`TimestampMixin`). Agregada en la
migración `20261213_1200_google_calendar_links_event_source`. La importación es de solo
lectura: Ynara no escribe nada en Google.

No se guarda el access token (vive una hora: se pide uno nuevo en cada sincronización) ni
el mail ni el `sub` de la cuenta de Google. El refresh token **nunca sale del backend**: ni
en la API, ni en la exportación, ni en logs.

| Columna | Tipo | Notas |
|---|---|---|
| `user_id` | UUID PK, FK → users.id, ON DELETE CASCADE | Una conexión por usuario |
| `refresh_token_enc` | BYTEA NOT NULL | AES-256-GCM por usuario (`nonce \|\| ciphertext \|\| tag`) con `info` de HKDF propio `ynara-google-calendar-v1:` (`encrypt_google_token` en `app/core/crypto.py`): no es la key de la memoria |
| `status` | `google_calendar_link_status_enum` NOT NULL | `connected` / `revoked` (la persona quitó el acceso en Google o venció: los eventos importados se quedan y la app ofrece reconectar) / `error` (Google rechazó la sincronización por otra causa) |
| `last_synced_at` | TIMESTAMPTZ | Última sincronización completa; `null` hasta la primera |
| `last_error` | VARCHAR | Un **código** (`invalid_grant`, `google_unavailable`, `google_rejected`, `token_unreadable`), nunca un texto de Google; `null` si la última salió bien |
| `connected_at` | TIMESTAMPTZ NOT NULL | Cuándo se conectó (o reconectó) |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

### tasks

**OPERATIVA**, no sagrada (sin 🔴): tareas/prioridades del día del usuario que el
dashboard "Hoy" de la web consume vía `/v1/tasks` (dominio TAREAS, Fase D1, espejo de
Agenda/ADR-023). Las crea el alias `agente` desde la conversación (`task.create_task`,
idempotente) o la persona a mano desde Hoy (`POST /v1/tasks`, sin dedupe); el CRUD HTTP
expone `GET`, `POST`, `PATCH` (parcial) y `DELETE`. El shape espeja
`packages/shared-schemas/src/today.ts` (`TaskSchema`: "Pydantic gana, Zod sigue").
Modelo en `app/models/task.py` (`UUIDPKMixin` + `TimestampMixin`). Agregada en la
migración `20260622_1400_tasks_table`.

A diferencia de `calendar_events` (donde `start_at`/`duration_min` son NOT NULL),
`scheduled_at` y `duration_min` son **NULLABLE**: una prioridad puede no tener horario
fijo (el front los declara `.nullable()`). El fin del bloque (cuando hay horario) es
derivado (`scheduled_at + duration_min`). No hay invariante entre campos (a diferencia
de Agenda).

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed btree |
| `title` | VARCHAR NOT NULL | Título de la tarea (min 1 en el schema) |
| `status` | `task_status_enum` NOT NULL | pending / done. Arranca `pending`; el `PATCH` lo togglea (el check del front) |
| `scheduled_at` | TIMESTAMPTZ | Hora agendada (instante con offset), **nullable** (`null` si la tarea no tiene horario) |
| `duration_min` | INTEGER | Duración estimada en minutos (> 0 en el schema), **nullable** |
| `mode` | `mode_enum` | Modo que tinta la tarea en Hoy, **nullable** (`null` = transversal). Reusa `mode_enum` (`create_type=False`) |
| `priority` | `task_priority_enum` NOT NULL, `server_default 'normal'` | normal / alta («lo importante» de Hoy). El default del server cubre las filas viejas y una API anterior que no la manda |
| `completed_at` | TIMESTAMPTZ | Cuándo se completó, **nullable**. La mantiene `TaskStore` (se pone al pasar a `done`, se limpia al volver a `pending`); `null` en las hechas de antes de `20261229_1200_tasks_completed_at`. La usa `GET /v1/recap`; las tools `task.*` no la devuelven |
| `position` | INTEGER | Lugar que le dio la persona a mano (`POST /v1/tasks/reorder`), desde 0, **nullable** (`null` = sin mover, va después de las ordenadas). No es única. Las tools `task.*` no la devuelven. Agregada en `20261229_1300_tasks_position` |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

`mode` y `priority` llegan con la migración `20261212_1200_tasks_mode_priority_reminder_done`
(B3, ver [`MIGRATIONS.md`](./MIGRATIONS.md)); el `status` del `PATCH` sigue togglando
`pending`/`done` y el mismo `PATCH` cambia `title`, `scheduled_at`, `mode` y `priority`.

**Índices**:
- `ix_tasks_user_id` (btree, por `user_id`) — queries por usuario + cascade-delete.

**Idempotencia** (Fase D1 / ADR-021): `TaskStore.create_task` deduplica por la tupla
natural `(user_id, title, scheduled_at)` (con `IS NULL` cuando no hay horario), así un
retry de la pasada async del agente no crea el mismo to-do dos veces.

### device_tokens

**OPERATIVA**, no sagrada (sin 🔴): device tokens de push (FCM/APNS/web push) de los
dispositivos del usuario. Una suscripción de Web Push (ADR-042) es una fila `web` con el
endpoint en `token` y sus claves en `p256dh` y `auth` (la guarda `POST /v1/push/subscriptions`);
los despachos de `app/workflows/` (`reminder_dispatch`, `event_alerts`, `daily_brief`) le
mandan los avisos y borran las que el servicio de push da por muertas (404/410). Los
tokens de mobile no tienen claves y hoy no reciben nada. Modelo en `app/models/device_token.py` (`UUIDPKMixin` + `TimestampMixin`).
Agregada en la migración `20260625_1100_device_tokens_table`; `p256dh` y `auth`, en
`20261216_1200_device_tokens_web_push_keys`, que también lleva `token` de 512 a 2048.

Privacidad (regla #4): el `token` ES una credencial de envío — el unregister va por **body**
(no por path, no aparece en URLs/logs) y la entrega loguea solo conteos, nunca el token.
`DeviceTokenOut` no expone `user_id` ni las claves.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed btree |
| `platform` | `device_platform_enum` NOT NULL | ios / android / web |
| `token` | VARCHAR(2048) NOT NULL UNIQUE | Token de push o endpoint de Web Push; UNIQUE global (un re-registro re-asigna el dueño, no duplica). 2048 porque un endpoint de WNS (Edge en Windows) puede pasar los 512 |
| `p256dh` | VARCHAR(128) NULL | Web Push: la clave pública P-256 del navegador (base64url). `NULL` en mobile |
| `auth` | VARCHAR(64) NULL | Web Push: el secreto de 16 bytes de la suscripción (base64url). `NULL` en mobile |
| `last_seen_at` | TIMESTAMPTZ NOT NULL DEFAULT now() | Último registro/visto del dispositivo |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Índices**:
- `ix_device_tokens_user_id` (btree, por `user_id`) — queries por usuario + cascade-delete.

**Constraint**: `uq_device_tokens_token` (UNIQUE sobre `token`) — un dispositivo no se
duplica; `DeviceTokenStore.register` hace upsert por token (re-asigna `user_id`/`platform`/
`last_seen_at`).

### reminders

**OPERATIVA**, no sagrada (sin 🔴): recordatorios por-tiempo del usuario. El tool
`reminder.set` / `reminder.list` (`app/llm/tools/reminder.py`) los crea/lista y el scheduler
(`app/workflows/reminder_dispatch.py`, beat cada minuto) despacha los vencidos (`remind_at <=
now`), les manda el aviso por Web Push y los marca `sent`. Tabla **DEDICADA** (NO se reusan `tasks`): un recordatorio es un
aviso por-tiempo, no una prioridad del día. Modelo en `app/models/reminder.py` (`UUIDPKMixin`
+ `TimestampMixin`). Agregada en la migración `20260625_1200_reminders_table`; `recurrence`, `recurrence_start` y `series_id`, en
`20261219_1200_reminders_recurrence`.

`text` (no `title`, a diferencia de `Task`) mapea el `text` del contrato de la tool;
`remind_at` mapea el `when`. Privacidad (regla #4): `text` es contenido del usuario, NO se
loguea.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed btree |
| `text` | VARCHAR NOT NULL | Texto del recordatorio (min 1 en el schema) |
| `remind_at` | TIMESTAMPTZ NOT NULL | Cuándo avisar (instante con offset) |
| `status` | `reminder_status_enum` NOT NULL | pending / sent / cancelled / done. Arranca `pending`; el scheduler lo pasa a `sent` al vencer: `sent` es «vencido y despachado», no «llegó a un dispositivo» (sin suscripciones, con `notify_reminders` en `false`, con el envío fallido o vencido hace más de 30 minutos también queda `sent`; solo un error pasajero en todas las suscripciones lo deja `pending` para el minuto siguiente, ADR-042). Un `PATCH` que mueve un `sent` a una hora futura lo vuelve a `pending`; el usuario puede pasarlo a `cancelled` o a `done` (lo cerró desde Hoy; deshacer es volver a `pending`). Solo se despachan los `pending` |
| `recurrence` | VARCHAR(200), nullable | La regla (`RRULE:FREQ=DAILY`) si se repite: la fila es la serie, queda `pending` y `remind_at` es la próxima fecha en la hora local de la persona (ADR-042 D4b). `NULL`: avisa una vez |
| `recurrence_start` | TIMESTAMP sin huso, nullable | Solo en una serie: la primera fecha pedida, según el reloj de la persona. De ahí salen todas las demás, así la hora no se corre con el horario de verano ni al cambiar de huso |
| `series_id` | UUID FK → reminders.id, ON DELETE CASCADE, nullable | En la fila de un día ya avisado, hecho o pospuesto, la serie de la que salió. Al cerrar otro día se borran las de más de 7 días |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Índices**:
- `ix_reminders_user_id` (btree, por `user_id`) — cascade-delete + lookups simples.
- `ix_reminders_user_id_remind_at` (btree compuesto, `(user_id, remind_at)`) — listado por-usuario (filtra por user, ordena por horario sin sort).
- `ix_reminders_status_remind_at` (btree compuesto, `(status, remind_at)`) — scan GLOBAL del scheduler (`WHERE status='pending' AND remind_at<=now`, cross-user) sin seq-scan + sort.
- `ix_reminders_series_id` (btree) — borrado en cascada y limpieza de los días viejos.

**Idempotencia** (ADR-021): `ReminderStore.create_reminder` (vía el agente) deduplica por la
tupla natural `(user_id, text, remind_at, recurrence)`. El POST REST usa `add_reminder` (sin dedup: un
alta explícita siempre crea).

### invite_codes

**OPERATIVA**, no sagrada (sin 🔴): códigos de invitación del registro. Con
`AUTH_INVITE_REQUIRED` prendido (por default está apagado), `POST /v1/auth/register` exige uno con cupo y
lo descuenta en la misma transacción del alta (`app/services/invites.py`). El panel admin
los crea, lista con su uso y da de baja (`/v1/admin/invite-codes`). Modelo en
`app/models/invite_code.py` (`UUIDPKMixin` + `TimestampMixin`). Agregada en la migración
`20261130_1200_invite_codes_table`.

Privacidad (regla #4): el `code` funciona como credencial de alta; no va a logs ni a
`admin_audit.meta`. El alta deja ahí `{"max_uses", "expires": bool}` y la baja `{"uses", "max_uses"}`.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()` |
| `code` | VARCHAR(32) NOT NULL UNIQUE | Normalizado (`strip().upper()`) al crear y al consumir; letras, dígitos y guiones. Sin código en el alta, el service genera 10 caracteres al azar sin ambiguos |
| `max_uses` | INTEGER NOT NULL | Cupo total (1..10000 desde el wire) |
| `uses` | INTEGER NOT NULL DEFAULT 0 | Registros que entraron con el código |
| `is_active` | BOOLEAN NOT NULL DEFAULT true | Baja lógica: la fila queda para el historial de uso |
| `expires_at` | TIMESTAMPTZ NULL | Vencimiento opcional (se compara contra `now()` de la base) |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Constraints**: `uq_invite_codes_code` (UNIQUE sobre `code`, lo usa el consumo) y los
CHECK `ck_invite_codes_max_uses_positive` (`max_uses >= 1`),
`ck_invite_codes_uses_non_negative` (`uses >= 0`) y `ck_invite_codes_uses_within_max`
(`uses <= max_uses`).

**Sin carreras**: el consumo es un único `UPDATE ... SET uses = uses + 1 WHERE code = ?
AND is_active AND uses < max_uses AND (expires_at IS NULL OR expires_at > now())
RETURNING id`. Dos registros concurrentes se serializan en el lock de la fila y el
segundo re-evalúa el `WHERE` sobre la versión nueva, así que el último cupo lo gana uno
solo. El CHECK `uses <= max_uses` es el respaldo.

### llm_usage_daily

**OPERATIVA**, no sagrada (sin 🔴): tokens y costo estimado del modelo por usuario, día y
modelo, para el tope diario del chat (`CHAT_DAILY_COST_LIMIT_USD`, y
`CHAT_DAILY_TOKEN_LIMIT` para los modelos sin precio) y `GET /v1/admin/usage`. Modelo en
`app/models/llm_usage.py` (`TimestampMixin`, sin `UUIDPKMixin`: PK compuesta). Agregada en
la migración `20261130_1300_llm_usage_daily_table`. La escribe `ChatService.run_turn` al
final de cada turno (también los degradados) con un `INSERT … ON CONFLICT DO UPDATE` que
suma (`LlmUsageStore.record`, `app/services/usage.py`), en la transacción del turno y en
un savepoint propio (si falla, el turno sigue sin ese uso). También suman, con
`record_usage`, el clasificador del modo, la consolidación de memoria (turno y sesión) y
la pasada del agente, desde el worker: en una transacción propia que commitea en el
momento (`record_usage_apart`, `app/workflows/_engine.py`), no en la transacción larga del
worker, que bloquearía la fila del usuario con llamadas de red en el medio. El chequeo del tope toma antes
un lock consultivo de transacción por usuario (espera acotada a 5 s), así los turnos del
mismo usuario van en serie.

`day` es la fecha en `APP_TIMEZONE` (`America/Argentina/Buenos_Aires`), fija para todos:
un huso editable por el usuario dejaría correr el corte del tope. Privacidad (regla #4):
solo contadores y el id del modelo, nunca texto.

| Columna | Tipo | Notas |
|---|---|---|
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | PK (1/3) |
| `day` | DATE | PK (2/3); indexed btree |
| `model` | VARCHAR(200) | PK (3/3); id que informó el proveedor (recortado a 200) |
| `prompt_tokens` | BIGINT NOT NULL DEFAULT 0 | Entrada, con la caché de prompts |
| `completion_tokens` | BIGINT NOT NULL DEFAULT 0 | Salida |
| `calls` | INTEGER NOT NULL DEFAULT 0 | Llamadas que respondieron (las degradadas no cuentan) |
| `unknown_calls` | INTEGER NOT NULL DEFAULT 0 | De esas, las que no informaron el uso: no suman tokens (desconocido, no cero) |
| `cache_read_tokens` | BIGINT NOT NULL DEFAULT 0 | Parte de `prompt_tokens` leída de la caché del proveedor |
| `cache_write_tokens` | BIGINT NOT NULL DEFAULT 0 | Parte de `prompt_tokens` escrita en la caché |
| `cost_micros` | BIGINT NOT NULL DEFAULT 0 | Costo estimado en micro-USD con el precio del modelo al sumar (`app/llm/pricing.py`); 0 si el modelo no tiene precio. Migración `20261208_1300_llm_usage_daily_cache_cost` |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin; el upsert pone `updated_at = now()` a mano (`onupdate` no corre en un ON CONFLICT) |

**Índices**:
- `pk_llm_usage_daily` (`user_id`, `day`, `model`) — el upsert y la suma del tope (`WHERE user_id AND day`).
- `ix_llm_usage_daily_day` (btree, por `day`) — el rango de días del admin, cross-user.

**Constraints**: `ck_llm_usage_daily_<contador>_non_negative` (`>= 0`) sobre
`prompt_tokens`, `completion_tokens`, `calls`, `unknown_calls`, `cache_read_tokens`,
`cache_write_tokens` y `cost_micros`.

### subscriptions

**OPERATIVA**, no sagrada (sin 🔴): una suscripción a Premium con Mercado Pago (ADR-043).
Modelo en `app/models/subscription.py`; agregada en la migración
`20261216_1300_users_premium_until_subscriptions`. El `id` es también el
`external_reference` que se le manda a Mercado Pago: un id opaco, nunca el `user_id` ni el
mail. La escribe `app/services/billing.py` (el checkout crea la fila `pending`; webhook,
`/sync` y la reconciliación diaria la actualizan con `apply_preapproval`, el único lugar que
aplica un preapproval, con `SELECT … FOR UPDATE`). `cancelled` es terminal: un preapproval
viejo aplicado tarde no la revive.

Privacidad (regla #4): sin mail, sin monto y sin datos de tarjeta. El mail del pagador va
a Mercado Pago en el checkout y no se guarda.

| Columna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | `gen_random_uuid()`; es el `external_reference` |
| `user_id` | UUID FK → users.id, ON DELETE CASCADE | indexed btree |
| `provider` | `subscription_provider_enum` NOT NULL | Hoy solo `mercadopago` |
| `provider_id` | VARCHAR(64) UNIQUE | Id del preapproval; NULL hasta que Mercado Pago lo crea |
| `status` | `subscription_status_enum` NOT NULL | pending / authorized / paused / cancelled |
| `next_payment_date` | TIMESTAMPTZ | Próximo cobro según Mercado Pago |
| `cancelled_at` | TIMESTAMPTZ | Cuándo se dio de baja (acá o en Mercado Pago) |
| `created_at`, `updated_at` | TIMESTAMPTZ | TimestampMixin |

**Índices**: `ix_subscriptions_user_id` (btree) y `uq_subscriptions_provider_id` (único).

## Migración inicial

Mergeada. La migración inicial vive en `apps/backend/alembic/versions/`
e incluye:

1. Extensión `pgvector` activa.
2. Los 4 enums (`mode_enum`, `memory_layer_enum`, `llm_model_enum`,
   `audit_operation_enum`). El enum `turn_role_enum` NO está acá: se agrega en la
   migración `20260614_1700_conversation_turns_table` (ver abajo).
3. Las 6 tablas en orden de FKs: `users` → `sessions` → `semantic_memory`,
   `episodic_memory`, `procedural_memory`, `audit_log`.
4. Índices HNSW sobre embeddings.
5. Tests up/downgrade ida y vuelta.

La migración `20260614_1700_conversation_turns_table` agrega el enum
`turn_role_enum` + la tabla `conversation_turns` (FKs a `users` y `sessions`),
llevando el total a **7 tablas** (#209). La migración siguiente,
`20260615_0200_drop_redundant_conversation_turns_indexes`, reemplaza
los 3 índices parciales de `conversation_turns` por el único índice compuesto
`(user_id, session_id, seq)`. La migración `20260622_1200_calendar_events_table`
agrega el enum `event_status_enum` + la tabla operativa
`calendar_events` (FK a `users`, dominio Agenda ADR-023), llevando el total a
**9 tablas** (con `admin_audit`). La migración `20260622_1400_tasks_table`
agrega el enum `task_status_enum` + la tabla operativa `tasks` (FK a
`users`, dominio TAREAS Fase D1), llevando el total a **10 tablas**. Las migraciones
`20260625_1100_device_tokens_table` y `20260625_1200_reminders_table` agregan
las tablas operativas `device_tokens` (+ `device_platform_enum`) y `reminders` (+
`reminder_status_enum`), llevando el total a **12 tablas**; la migración intermedia
`20260625_1000_users_time_zone` agrega la columna `users.time_zone`. La migración
`20261130_1200_invite_codes_table` agrega la tabla operativa `invite_codes` (beta
cerrada) y `20261130_1300_llm_usage_daily_table`, la tabla operativa `llm_usage_daily`,
llevando el total a **14 tablas**.

Ver [`docs/MIGRATIONS.md`](./MIGRATIONS.md) para la cadena completa y la política.

## Wrappers de memoria

Implementados en `apps/backend/app/memory/` (M7, mergeado). Las
operaciones `search` / `add` / `update` / `delete` están activas.
`memory.add` NO escribe de forma síncrona (la consolidación es async;
ver `app/llm/tools/memory.py`). El engine es **in-house** (ADR-010,
que supersede ADR-003/Mem0): no se usa Mem0. Cifrado AES-256-GCM
per-user via `app/core/crypto.py` (`encrypt_for_user` /
`decrypt_for_user`, ADR-007 D3, mergeado).

**Módulos neutrales** (siblings de comportamiento, no tocan columnas de las tablas
sagradas):

- `app/memory/hashing.py` — sede única del formato de los digests de `audit_log`
  (`compute_record_hash` + `procedural_hash_payload`). Antes vivían como helpers
  privados de `app/llm/memory_engine.py` (boundary leak); ahora son la API pública de
  este módulo, importada por el motor de extracción y por los endpoints de memoria.
- `app/memory/embedding.py` — helper compartido `embed_one(embedder, text)`: embeddea un
  texto plaintext y devuelve el vector de 1024 floats. Antes duplicado como `_embed_one`
  en `semantic.py` / `episodic.py`.
- `app/memory/config.py` — loader de los thresholds de `ynara.config.json[memory]`:
  `DecayConfig` / `load_decay_config` (decay procedural, ADR-007 D1) y `RetentionConfig`
  / `load_retention_config` (retention episódica, ADR-007 D2). Pydantic frozen + strict +
  `extra='forbid'`, fail-fast (`MemoryConfigError`) pero **default-safe** (config viejo sin
  esas keys → defaults de ADR-007, no rompe).
