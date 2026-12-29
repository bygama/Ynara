# apps/backend — Backend de Ynara

FastAPI + Pydantic v2 + SQLAlchemy 2 async + Alembic + Celery + uv.
Cabeza del producto: **router LLM, memoria y tools del agente**. La
inferencia se consume por API (ADR-028) con dos alias de modelo:
`conversacional` y `agente`. Los datos de usuario solo van a los
proveedores aprobados y solo para la inferencia (regla #4).

## Antes de tocar nada

1. [`../../AGENTS.md`](../../AGENTS.md) — reglas no negociables del repo.
2. [`./AGENTS.md`](./AGENTS.md) — **reglas + mapa operativo del backend** (gates, capa LLM, tests, playbooks). Lectura obligatoria.
3. [`./docs/`](./docs/) — catálogos vivos (models, endpoints, tools, migraciones).

## Estado

- **Construido y mergeado**: capa LLM **M0–M8** completa — config single-source, cliente resiliente de los proveedores por API (pool + circuit breaker + respaldo), prompts por modo, tools de agente (calendar + task reales, síncronas en el chat — ADR-022; reminder stub), tools `memory.*` (M7), router LLM (M8). Auth JWT real (`/v1/auth` register/token/me), con registro abierto y, opcional, por código de invitación (`AUTH_INVITE_REQUIRED`, apagado por default). Endpoints `/v1/chat` (sync + SSE streaming), `/v1/sessions` (list/detail/close), `/v1/memory` (list/detail/export, PATCH/DELETE individual por capa, wipe total). Persistencia de turnos crudos cifrados (`conversation_turns`, operativa) en `/v1/chat` + consolidación **episódica** async al cerrar la sesión (`consolidate_session`: resume con el alias `agente`, embeddea, cifra y persiste en `episodic_memory`, purga los turnos). Workers Celery: consolidación async (semantic/procedural + episódica, con reintentos ante fallas transitorias del proveedor e idempotente por turno) + decay procedural. Cifrado AES-256-GCM per-user (`app/core/crypto.py`). Guard anti-prod (`app/core/db_guard.py`). Migraciones: cadena de **29** (de `initial_schema` hasta `calendar_events.notes`/`meeting_url`, pasando por `tasks.completed_at`, `tasks.position`, los recordatorios que se repiten, `users.premium_until` y la tabla `subscriptions` de los planes, las claves de Web Push de `device_tokens`, `google_calendar_links` y `calendar_events.source`, `tasks.mode`/`tasks.priority` y el `done` de los recordatorios); 16 tablas, 14 enums, pgvector + pgcrypto. Ver [`docs/MIGRATIONS.md`](./docs/MIGRATIONS.md).
- **Inferencia**: `LLM_BACKEND=api` arma un cliente por proveedor de `LLM_PROVIDERS`
  según su `protocol` (`OpenAICompatClient` o `AnthropicClient`, ADR-031), en orden de
  prioridad, detrás de un `ResilientClient` con respaldo (ADR-028). El código pide un alias (`conversacional` o `agente`) y cada proveedor lo
  traduce a su id de modelo. Un modo o una tarea interna puede tener además un modelo
  propio (ADR-044). Los mensajes de salud se contestan siempre con el alias. Default `LLM_BACKEND=fake` (`FakeLlmClient` determinista,
  sin red); production no arranca con el fake. `EMBEDDING_BACKEND=api` arma el
  `ApiEmbeddingClient` contra el proveedor de embeddings (`EMBEDDING_BASE_URL`,
  `EMBEDDING_API_KEY`, `EMBEDDING_MODEL`, default `BAAI/bge-m3`); el default es `fake`
  y production no arranca con él. El reranker es un passthrough en todos los entornos
  (ADR-028 D5).

## Estructura

```
app/
├── main.py          # entrypoint FastAPI (lifespan, CORS, 14 routers v1)
├── enums.py         # StrEnums cross-domain (Mode, MemoryLayer, LlmModel, AuditOperation, TurnRole, EventStatus, TaskStatus, TaskPriority, DevicePlatform, ReminderStatus)
├── core/            # config (Settings lazy), constants (EMBEDDING_DIM, alias de modelo), crypto, deps (engine async lazy), security (JWT PyJWT+bcrypt — ADR-015), db_guard, ratelimit, request_id (X-Request-ID), logging_setup (logs en JSON), token_store, observability, paths, urls (URL base de un proveedor)
├── api/v1/          # routers, un archivo por dominio (auth, chat, sessions, events, tasks, reminders, devices, today, memory, modes, onboarding, users, health) + subpaquete admin/ (metrics, playground)
├── models/          # SQLAlchemy 2 (user, session, conversation_turn operativa, calendar_event, task, reminder, device_token, admin_audit, memory 🔴, audit 🔴)
├── schemas/         # Pydantic v2 (mirror de models + payloads de API; *_api.py: envelopes)
├── services/        # lógica de negocio sin framework (auth, chat, memory, admin_metrics, notifications) + stores de dominio operativo (calendar.py, tasks.py, reminders.py, devices.py)
├── llm/             # capa de inferencia — config, clients/, prompts/, tools/, router (M8)
├── memory/          # 🔴 wrappers de las 3 capas sagradas + AuditStore (escritura de audit_log)
│                     #   + módulos neutrales (no sagrados): hashing.py (digests de audit_log),
│                     #   embedding.py (embed_one), config.py (decay+retention de [memory]),
│                     #   conversation_turns.py (store del buffer operativo de turnos)
├── workers/         # Celery (consolidación async + beat_schedule de jobs periódicos)
└── workflows/       # consolidation, decay, episodic_retention, audit_retention, agent_pass (dormant), _engine, _turn_marker

alembic/             # Migraciones (env.py acepta TEST_DATABASE_URL)
docs/                # Catálogos vivos (MODELS, ENDPOINTS, TOOLS, MIGRATIONS)
tests/               # Pytest async (unit + integration con DB real)
```

Detalle de la capa LLM y los gates: [`./AGENTS.md`](./AGENTS.md).

## Comandos

Canónico con `uv`. Si `uv` no está en PATH (p.ej. Windows), reemplazá
`uv run python` por `.venv\Scripts\python.exe`.

```sh
uv sync                                            # instalar deps (dev: uv sync --extra dev)
uv run uvicorn app.main:app --reload --port 8080   # dev server
uv run pytest                                      # tests (excluye integration)
uv run pytest -m integration                       # tests de DB real (necesita TEST_DATABASE_URL)
uv run ruff check . && uv run ruff format .        # lint + format
uv run alembic upgrade head                        # aplicar migraciones
uv run celery -A app.workers.celery_app worker     # worker async
```

## Variables de entorno

Copiar `.env.example` a `.env` (gitignored). Críticas:

| Var | Para qué |
|---|---|
| `DATABASE_URL` | Postgres (`postgresql+asyncpg://...`). MVP: session pooler de Supabase. |
| `REDIS_URL` | Broker + result backend de Celery. |
| `JWT_SECRET` | Firma de tokens (auth). |
| `LLM_BACKEND` | `fake` (default, `FakeLlmClient` sin red) o `api` (proveedores de `LLM_PROVIDERS`). Production exige `api`. |
| `LLM_PROVIDERS` | Lista JSON de proveedores en orden de prioridad: `name`, `protocol` (`openai` por default o `anthropic`), `base_url`, `models` (`{alias: model_id}` con `conversacional` y `agente` y, opcionales, los cinco modos, `clasificador` y `consolidacion`), `supports_reasoning_effort` (solo `openai`), `thinking` por alias (solo `anthropic`, obligatorio) y `timeout_s` opcional (ADR-028, ADR-031, ADR-044). |
| `LLM_API_KEY_<NAME>` | Credencial de cada proveedor (`<NAME>` es su `name` en mayúsculas). Secreto: solo en el entorno, nunca en el JSON, la config ni los logs. |
| `EMBEDDING_BACKEND` | `fake` (default, `FakeEmbeddingClient` sin red) o `api` (el proveedor de `EMBEDDING_BASE_URL`). Production exige `api`. |
| `EMBEDDING_BASE_URL` | URL base de la API del proveedor de embeddings, con el `/v1` (https). |
| `EMBEDDING_API_KEY` | Credencial del proveedor de embeddings. Secreto, igual que las `LLM_API_KEY_<NAME>`. |
| `EMBEDDING_MODEL` | Id del modelo en el proveedor (default `BAAI/bge-m3`); tiene que dar vectores de 1024 dimensiones (ADR-028 D4). |
| `VOICE_STT_BACKEND` / `VOICE_TTS_BACKEND` | Voz por API (ADR-029), cada sentido por su lado: `off` (503 `voice_disabled`), `fake` (default, sin red), `openai` o `elevenlabs`. Production exige setear los dos, a un proveedor o a `off`. |
| `VOICE_OPENAI_API_KEY` / `VOICE_ELEVENLABS_API_KEY` | Credencial del proveedor de voz elegido. Secreto, igual que las `LLM_API_KEY_<NAME>`. |
| `VOICE_OPENAI_*` / `VOICE_ELEVENLABS_*` | URL base, modelos de STT y TTS, voz (`VOICE_OPENAI_TTS_VOICE`, `VOICE_ELEVENLABS_VOICE_ID`, obligatorio con el TTS de ElevenLabs) e instrucciones de estilo del TTS de OpenAI (no se mandan con `tts-1` / `tts-1-hd`). |
| `VOICE_LANGUAGE`, `VOICE_MAX_AUDIO_BYTES`, `VOICE_MAX_SPEECH_CHARS`, `VOICE_TIMEOUT_S` | Idioma del audio (`es`), tope del audio entrante (2 MiB), tope del texto a sintetizar (2000, hasta 4096) y timeout de red por operación (30s). |
| `VOICE_REQUEST_DEADLINE_S` | Plazo total de un request de voz (60s): subida del audio (408), llamada al STT y espera de los headers del TTS (504). |
| `VOICE_{STT,TTS}_{MAX_REQUESTS,WINDOW_SECONDS}` | Rate-limit por usuario y por sentido (30 por 60s). fail-open si Redis cae. |
| `VOICE_DAILY_AUDIO_SECONDS` / `VOICE_DAILY_SPEECH_CHARS` | Cuota diaria por usuario (1800 s de audio estimados por tamaño a 16 kbit/s, ajustados a los reales si el proveedor los informa; 20000 caracteres), con corte a la medianoche de Buenos Aires. Se reserva antes de llamar al proveedor y se queda si la llamada falla; al llegar, 429 `voice_quota_exceeded`. Con audio de bitrate bajo los segundos reales pueden ser hasta ~2x lo estimado. fail-open si Redis cae. |
| `GOOGLE_CLIENT_ID` | Client ID web de Google para `POST /v1/auth/google` (ADR-032). Vacío (default) apaga la entrada con Google: la ruta da 404. No es secreto, pero va en el entorno. |
| `AUTH_GOOGLE_MAX_ATTEMPTS` / `AUTH_GOOGLE_WINDOW_SECONDS` | Rate-limit por IP de la entrada con Google (30 por 900s). fail-open si Redis cae. |
| `TEST_DATABASE_URL` | Solo tests de integración — DB **dedicada**, nunca prod. |
| `MEMORY_ENCRYPTION_MASTER_KEY` | Cifrado de memoria (implementado, ADR-007 D3). |

Los alias de modelo (`role`, `writes_memory` y `context_tokens`) y el alias de cada
modo NO van en `.env`: viven en [`../../ynara.config.json`](../../ynara.config.json).

## Base de datos: dev vs prod

> **Regla de oro:** en desarrollo apuntás a una DB **local**; a la DB de
> **prod** (Supabase) sólo se apunta a propósito. Un guard de arranque
> (`app/core/db_guard.py`, llamado en el lifespan de `app/main.py`) **aborta el
> boot** si la app corre en modo NO-producción contra un host de prod conocido
> sin opt-in explícito. Esto evitó que se repita el incidente del 2026-05-31,
> donde una corrida en dev contra la DB de prod creó y borró un usuario real.

Sólo hay **un** `DATABASE_URL` activo en `.env`. Cambiar entre dev y prod es
cambiar ese valor (y, para prod intencional en dev, setear un flag).

### DEV — DB local (default seguro)

1. **Levantá el Postgres local con pgvector.** Reusá el mismo contenedor que
   los tests de integración (puerto `5433`). Si todavía no lo tenés:

   ```sh
   docker run -d --name ynara-pg -p 5433:5432 \
     -e POSTGRES_PASSWORD=test pgvector/pgvector:pg16
   ```

2. **Creá la DB de dev** `ynara_dev` (una sola vez):

   ```sh
   docker exec ynara-pg psql -U postgres -c "CREATE DATABASE ynara_dev;"
   ```

   Alternativa: reusá directamente la DB de tests `ynara_test` en vez de crear
   `ynara_dev` (ojo: tu data de dev y la de tests compartirían DB).

3. **Apuntá `DATABASE_URL` a la DB local** en tu `.env`:

   ```sh
   DATABASE_URL=postgresql://postgres:test@localhost:5433/ynara_dev
   ```

4. (Primera vez) aplicá las migraciones contra la DB de dev:

   ```sh
   uv run alembic upgrade head     # o: .venv\Scripts\python.exe -m alembic upgrade head
   ```

Con un host local el guard **no se dispara**: la app boota normal.

Atajo de un solo comando: `scripts/run-local.ps1` (Windows) o
`scripts/run-local.sh` (Linux/macOS) exportan ese `DATABASE_URL` de dev y
levantan uvicorn. Ver [`scripts/`](./scripts/).

### PROD — Supabase (intencional)

Hay dos formas, según el caso:

- **Deploy real:** `ENVIRONMENT=production`. El guard nunca aplica y la app
  boota contra prod normalmente (también endurece `JWT_SECRET`, oculta `/docs`,
  etc.).
- **Corrida dev-contra-prod consciente** (debug puntual, sin cambiar
  `ENVIRONMENT`): apuntá `DATABASE_URL` a Supabase **y** activá el opt-in:

  ```sh
  # .env  (o export en la shell)
  DATABASE_URL=postgresql://postgres:[password]@db.[ref].supabase.co:5432/postgres
  YNARA_ALLOW_PROD_DB=1
  ```

  Sin `YNARA_ALLOW_PROD_DB=1`, el guard aborta el arranque con este mensaje
  (sólo muestra el **host**, nunca el connection string con credenciales):

  ```text
  RuntimeError: Guard anti-prod: la app está booteando en modo NO-producción
  contra una base de datos que parece de PRODUCCIÓN (host: '...supabase.com').
  Esto fue un incidente real: una corrida en dev contra esta DB creó y borró un
  usuario en producción.

  Qué hacer:
    • Para DEV (lo habitual): apuntá DATABASE_URL a tu Postgres LOCAL, por ej.
        DATABASE_URL=postgresql://postgres:test@localhost:5433/ynara_dev
      (mismo contenedor pgvector de los tests; ver 'Base de datos: dev vs prod'
      en apps/backend/README.md).
    • Si querés correr dev CONTRA PROD a propósito: exportá YNARA_ALLOW_PROD_DB=1
      (corrida consciente, bajo tu responsabilidad).
    • En el deploy de producción esto no aplica: ENVIRONMENT=production boota
      normal.
  ```

### Resumen rápido

| Quiero… | `ENVIRONMENT` | `DATABASE_URL` | `YNARA_ALLOW_PROD_DB` |
|---|---|---|---|
| Dev contra DB local (default) | `development` | `...@localhost:5433/ynara_dev` | (sin setear) |
| Deploy de producción | `production` | Supabase | (sin setear, no aplica) |
| Dev contra prod a propósito | `development` | Supabase | `1` |

Hosts que el guard considera de prod: `*.supabase.co`, `*.supabase.com` y
cualquiera que contenga `pooler.supabase`. Tests bajo pytest nunca disparan el
guard (overridean `get_db` con la DB de tests).
