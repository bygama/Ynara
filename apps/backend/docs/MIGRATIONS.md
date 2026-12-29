# MIGRATIONS.md — Política de migraciones Alembic

## Naming

`YYYYMMDD_HHMM_descripcion_corta.py`

Ejemplos:
- `20260518_1430_add_episodic_memory_table.py`
- `20260520_0900_drop_legacy_session_field.py`

## Regla de oro

Una migración = un cambio lógico atómico. No mezclar cambios no
relacionados.

## downgrade obligatorio

Siempre implementar `downgrade()`. Si la migración borra datos sin
posibilidad de revertir (ej: drop column con datos), documentar en el
docstring + agregar el riesgo al PR.

## Tablas sagradas 🔴

Las siguientes tablas requieren **tests pasando + 1 aprobación humana
explícita** (review formal en el PR, además del operador autor) para
cualquier migración que las afecte (regla #3 de `AGENTS.md`):

- `semantic_memory`
- `episodic_memory`
- `procedural_memory`
- `audit_log`

(`users` / `sessions` / `conversation_turns` son **operativas**: review normal en
el PR, sin el gate extra de regla #3. El perímetro sagrado es la memoria cifrada
del moat + el `audit_log` inmutable — la misma lista que AGENTS §0 /
`app/models/{memory,audit}.py`. `conversation_turns` es un buffer transitorio que
se purga tras consolidar; aunque cifra su `content` per-user por regla #4, no es
parte del moat: su migración va por review normal.)

Esto es regla #3 de [`AGENTS.md`](../../../AGENTS.md).

## Migraciones registradas

| Archivo | Revision | Down revision | Qué hace |
|---|---|---|---|
| `20260529_1949_initial_schema.py` | `b7b06025f4bb` | (inicial) | 6 tablas sagradas/operativas, 4 enums, pgvector + pgcrypto. |
| `20260602_1015_audit_log_block_update_trigger.py` | `a1f3c9d27e84` | `b7b06025f4bb` | Trigger BEFORE UPDATE que bloquea UPDATE sobre `audit_log` (inmutabilidad). |
| `20260614_1700_conversation_turns_table.py` | `c4e8a1d50b93` | `a1f3c9d27e84` | Tabla **operativa** `conversation_turns` (buffer de turnos para la episódica, issue #209) + enum `turn_role_enum` + UNIQUE `(session_id, seq)` + 3 índices parciales. |
| `20260615_0200_drop_redundant_conversation_turns_indexes.py` | `b7e2f4a16c9d` | `c4e8a1d50b93` | Tabla **operativa** `conversation_turns`: dropea los 3 índices parciales (`user_id`; `session_id`; `(session_id, seq)`) y crea el único índice compuesto `(user_id, session_id, seq)` que matchea el patrón real de queries del store. El `downgrade` recrea los 3 originales (round-trip limpio). |
| `20260619_1200_add_is_admin_and_admin_audit.py` | `f3a9c1d27e84` | `b7e2f4a16c9d` | Agrega `is_admin` a `users` (`server_default=false`, no rompe filas existentes) + crea la tabla **operativa** `admin_audit` (audit de acciones del operador del panel `/v1/admin/*`; NO es `audit_log`, que es sagrada e inmutable). `downgrade` simétrico (dropea solo la columna y la tabla). |
| `20260620_2200_index_operational_date_columns.py` | `d1c2b3a49e87` | `f3a9c1d27e84` | Índices btree **aditivos** sobre tablas **operativas**: `sessions.started_at` y `users.created_at` (el panel admin filtra/agrupa por fecha en casi todos sus endpoints; sin índice = sequential scans crecientes). `downgrade` simétrico. |
| `20260622_1200_calendar_events_table.py` | `e5d9f2a73c1b` | `d1c2b3a49e87` | Tabla **operativa** `calendar_events` (dominio Agenda, ADR-023) + enum `event_status_enum` + FK a `users` (`ON DELETE CASCADE`) + índices en `user_id` y `start_at`. NO toca `mode_enum` (ya existe; `mode` lo reusa con `create_type=False`). `downgrade` dropea índices + tabla + el enum (round-trip limpio). |
| `20260622_1400_tasks_table.py` | `c3dcbf9ab7d9` | `e5d9f2a73c1b` | Tabla **operativa** `tasks` (dominio TAREAS, Fase D1, espejo de Agenda) + enum `task_status_enum` (pending/done) + FK a `users` (`ON DELETE CASCADE`) + índice en `user_id`. `scheduled_at` / `duration_min` NULLABLE (una prioridad puede no tener horario). El alta la hace el agente (`task.create_task`); el CRUD HTTP expone GET + PATCH (toggle de estado). `downgrade` dropea índice + tabla + el enum (round-trip limpio, simétrico). |
| `20260623_1200_index_episodic_occurred_at.py` | `e5f1a2b3c4d6` | `c3dcbf9ab7d9` | Índice btree **aditivo** sobre la tabla **SAGRADA** `episodic_memory` (`occurred_at`, regla #3): el panel admin lista la episódica reciente con `ORDER BY occurred_at DESC LIMIT N` sin filtro de `user_id` → seq-scan + sort de toda la tabla; un btree ascendente sirve el DESC por backward scan. NO destruye datos; `downgrade` simétrico (dropea solo el índice). |
| `20260624_1200_index_memory_created_at.py` | `b8e4f2a1c3d6` | `e5f1a2b3c4d6` | Índices btree **aditivos** sobre las 3 tablas **SAGRADAS** de memoria (`semantic_memory`/`episodic_memory`/`procedural_memory`, `created_at`, regla #3): las métricas de crecimiento/moat del panel admin (`admin_metrics.py`) corren `COUNT WHERE created_at < start` + `date_trunc('day', created_at)` cross-user → seq-scan + sort por request. NO destruye datos; `downgrade` simétrico (dropea solo los 3 índices, orden inverso). |
| `20260624_1400_index_tasks_user_id_scheduled_at.py` | `c1d2e3f4a5b6` | `b8e4f2a1c3d6` | Índice btree **aditivo** sobre la tabla **operativa** `tasks` (`(user_id, scheduled_at)`, ALB-04): el listado del dashboard "Hoy" filtra por `user_id` y ordena por `scheduled_at` → el compuesto acota el scan al user y sirve el orden sin sort. NO toca `ix_tasks_user_id` (FK). `downgrade` simétrico. |
| `20260625_1000_users_time_zone.py` | `a7b1c2d3e4f5` | `c1d2e3f4a5b6` | Agrega `time_zone` a `users` (tabla **sensible**, no sagrada): `VARCHAR(64)` NOT NULL `server_default='UTC'` (no rompe filas existentes, sin backfill). Lo usa el preámbulo de fecha/hora del chat + el "hoy" del dashboard en el huso del user. `downgrade` simétrico (dropea solo la columna). |
| `20260625_1100_device_tokens_table.py` | `b2c3d4e5f6a7` | `a7b1c2d3e4f5` | Tabla **operativa** `device_tokens` (tokens de push) + enum `device_platform_enum` (ios/android/web) + FK a `users` (`ON DELETE CASCADE`) + índice en `user_id` + UNIQUE sobre `token` (un dispositivo no se duplica; un re-registro re-asigna el dueño). `downgrade` dropea índice/unique + tabla + el enum (round-trip limpio). |
| `20260625_1200_reminders_table.py` | `c3d4e5f6a7b8` | `b2c3d4e5f6a7` | Tabla **operativa** `reminders` (recordatorios por-tiempo) + enum `reminder_status_enum` (pending/sent/cancelled) + FK a `users` (`ON DELETE CASCADE`) + índice en `user_id` + 2 compuestos: `(user_id, remind_at)` (listado por-usuario) y `(status, remind_at)` (scan GLOBAL del scheduler). El alta la hace el agente (`reminder.set`) o el POST REST; el scheduler (`dispatch_due_reminders`, beat 1 min) despacha los vencidos. `downgrade` dropea índices + tabla + el enum (round-trip limpio, simétrico). |
| `20260628_1200_users_preferences.py` | `e5f6a7b8c9d0` | `c3d4e5f6a7b8` | Agrega `preferences` (JSONB) a `users` (tabla **sensible**, no sagrada): `server_default='{}'::jsonb` (no rompe filas existentes, sin backfill). Guarda las prefs **operativas** del onboarding (modos de interés + a11y) que persiste `POST /v1/onboarding` (ADR-026, fase G2); la memoria (mood/sobre-vos) es G4 aparte. `downgrade` simétrico (dropea solo la columna). |
| `20261117_1200_audit_log_origin_model_id.py` | `6a5be12eb0fd` | `e5f6a7b8c9d0` | Agrega `origin_model_id` (`VARCHAR(200)`, nullable) a la tabla **SAGRADA** `audit_log` (regla #3): el id de texto del modelo que originó la op, tal como lo informa el proveedor (o el alias, si el cliente no informa uno), porque con la inferencia por API (ADR-028) el modelo ya no es uno de los dos valores de `llm_model_enum`. `origin_model` y su enum quedan como están (no se quitan valores) y los escritores la dejan en NULL. Sin `server_default` ni backfill: el trigger de inmutabilidad bloquea el UPDATE de filas y el `ADD COLUMN` no las reescribe, así que las filas viejas quedan con NULL. Sin índice (el filtro del panel admin va acotado por `created_at`). `downgrade` **con pérdida**: dropea solo la columna y con ella los ids guardados (las filas quedan). |
| `20261130_1200_invite_codes_table.py` | `c4e8a1f2b9d3` | `6a5be12eb0fd` | Tabla **operativa** `invite_codes` del registro por invitación (no sagrada): `code` UNIQUE, `max_uses`, `uses` (default 0), `is_active` (default true), `expires_at` nullable, timestamps, y los CHECK `max_uses >= 1`, `uses >= 0` y `uses <= max_uses` (respaldo del cupo que el registro descuenta con un `UPDATE` condicional). No toca otras tablas ni enums. `downgrade` dropea la tabla (se pierden los códigos y su uso; los usuarios quedan). |
| `20261130_1300_llm_usage_daily_table.py` | `3c8e51d0a7b2` | `c4e8a1f2b9d3` | Crea la tabla operativa `llm_usage_daily` (no sagrada): tokens del modelo por usuario, día y modelo para el tope diario del chat (`CHAT_DAILY_TOKEN_LIMIT`) y `GET /v1/admin/usage`. PK compuesta `(user_id, day, model)`, FK a `users` con `ON DELETE CASCADE`, `CHECK (>= 0)` en los cuatro contadores, índice en `day`. No toca otras tablas ni enums. Sin backfill (el uso se cuenta desde el deploy). `downgrade` **con pérdida**: dropea índice y tabla con el uso registrado. |
| `20261202_1200_users_google_sub_session_epoch.py` | `9d2f6b1e8a47` | `3c8e51d0a7b2` | Agrega a `users` (tabla **sensible**, no sagrada) `google_sub` (`VARCHAR(255)`, nullable, único `uq_users_google_sub`) y `session_epoch` (`INTEGER` NOT NULL `DEFAULT 0`), para el ingreso con Google y el corte de sesiones (ADR-032). Sin backfill: las filas existentes quedan con `google_sub` NULL y época 0. `downgrade` **con pérdida**: dropea el único y las dos columnas, y las cuentas vinculadas con Google pierden el vínculo. |
| `20261208_1200_conversation_turns_actions.py` | `578dd95153b7` | `9d2f6b1e8a47` | Agrega `actions` (`JSONB`, nullable) a la tabla **operativa** `conversation_turns` (no sagrada): lo que hicieron las tools del turno del modelo (nombre, estado, id opaco, efecto; sin contenido), para que el historial del modelo sepa qué se ejecutó. Sin `server_default` ni backfill: los turnos existentes quedan en NULL. `downgrade` **con pérdida**: dropea la columna y el registro de acciones de los turnos sin purgar (el texto queda). |
| `20261208_1300_llm_usage_daily_cache_cost.py` | `bb44673115da` | `578dd95153b7` | Agrega a la tabla **operativa** `llm_usage_daily` (no sagrada) `cache_read_tokens`, `cache_write_tokens` y `cost_micros` (`BIGINT NOT NULL DEFAULT 0`, cada uno con `ck_llm_usage_daily_<columna>_non_negative`): el desglose de la caché y el costo estimado en micro-USD para el tope diario en plata (`CHAT_DAILY_COST_LIMIT_USD`). Sin backfill: las filas existentes quedan en 0. `downgrade` **con pérdida**: dropea los checks y las columnas (los tokens quedan). |
| `20261212_1200_tasks_mode_priority_reminder_done.py` | `2950c62ccf51` | `bb44673115da` | Diseño nuevo de Hoy (B3 y B4), aditivo sobre tablas **operativas** (no sagradas): `tasks.mode` (reusa `mode_enum`, nullable, sin default), `task_priority_enum` (`normal`/`alta`) nuevo y `tasks.priority` NOT NULL `server_default 'normal'` (las filas existentes quedan en `normal`, sin backfill), y `ALTER TYPE reminder_status_enum ADD VALUE IF NOT EXISTS 'done'` dentro de la transacción (Postgres ≥ 12 lo permite mientras no se use el valor en la misma transacción). `downgrade` **con pérdida**: pasa los `done` a `cancelled` y recrea `reminder_status_enum` sin `done` (Postgres no quita valores de un enum), y dropea `tasks.priority`, `task_priority_enum` y `tasks.mode`. |
| `20261213_1200_google_calendar_links_event_source.py` | `7c1e4a9d2b36` | `2950c62ccf51` | Google Calendar de solo lectura (ADR-041), aditiva sobre tablas **operativas** (no sagradas). Tabla nueva `google_calendar_links` (1:1 con `users`, `user_id` PK/FK `ON DELETE CASCADE`, `refresh_token_enc` BYTEA cifrado por usuario, `status` en `google_calendar_link_status_enum`, `last_synced_at`, `last_error` como código, `connected_at`); en `calendar_events`, `source` (`event_source_enum` `ynara`/`google`, NOT NULL `server_default 'ynara'`: las filas existentes quedan en `ynara`, sin backfill) y `external_id` (nullable), más el índice único parcial `uq_calendar_events_user_external_google` sobre `(user_id, external_id) WHERE source = 'google'`. Arranca con `SET LOCAL lock_timeout = '5s'`. `downgrade` **con pérdida**: borra los eventos importados (`source = 'google'`) para que no queden como propios editables, dropea índice, columnas, tabla y los dos enums; se pierde la conexión con Google. |
| `20261216_1200_device_tokens_web_push_keys.py` | `4e8a2c6f1d90` | `7c1e4a9d2b36` | Avisos por Web Push (ADR-042), aditiva sobre la tabla **operativa** `device_tokens` (no sagrada): `p256dh` (`VARCHAR(128)`) y `auth` (`VARCHAR(64)`), las dos nullable sin default (cambio de catálogo, sin reescribir la tabla; los tokens de mobile no tienen claves y las filas existentes quedan en `NULL`). Además lleva `token` de `VARCHAR(512)` a `VARCHAR(2048)` (un endpoint de WNS, Edge en Windows, puede pasar los 512; agrandar un `VARCHAR` tampoco reescribe la tabla ni el índice único). `device_platform_enum` ya traía `web`, así que no hay `ALTER TYPE ... ADD VALUE`. Arranca con `SET LOCAL lock_timeout = '5s'`. `downgrade` **con pérdida**: borra las filas con un `token` de más de 512 caracteres (si no, el `ALTER` a `VARCHAR(512)` falla), vuelve el tope a 512 y dropea las dos columnas; las suscripciones web dejan de servir hasta que el navegador se vuelva a suscribir. |
| `20261216_1300_users_premium_until_subscriptions.py` | `9b3f5d2a7c41` | `4e8a2c6f1d90` | Planes y cobro con Mercado Pago (ADR-043), aditiva sobre tablas **operativas** (no sagradas): `users.premium_until` (`TIMESTAMPTZ`, nullable, sin default ni backfill: todas las cuentas quedan en la gratuita), los enums `subscription_provider_enum` (`mercadopago`) y `subscription_status_enum` (`pending`/`authorized`/`paused`/`cancelled`) y la tabla `subscriptions` (FK a `users` `ON DELETE CASCADE`, índice en `user_id`, `provider_id` único). Arranca con `SET LOCAL lock_timeout = '5s'`. `downgrade` **con pérdida**: dropea índice, tabla, los dos enums y la columna; se pierden las suscripciones y los Premium otorgados (los cobros siguen en Mercado Pago). |
| `20261219_1200_reminders_recurrence.py` | `5d2c8b7e4f13` | `9b3f5d2a7c41` | Recordatorios que se repiten (ADR-042 D4b), aditiva sobre la tabla **operativa** `reminders` (no sagrada): `recurrence` (`VARCHAR(200)`), `recurrence_start` (`TIMESTAMP` sin huso) y `series_id` (`UUID`, FK a `reminders.id` `ON DELETE CASCADE`, con índice), las tres nullable, sin default ni backfill: los recordatorios que ya existen avisan una sola vez. Arranca con `SET LOCAL lock_timeout = '5s'`. Va **antes** que el código nuevo, y la API y el worker se publican juntos: un worker viejo (o uno al que se volvió atrás) deja la serie en `sent` y no avisa más. Esas filas se ven con `recurrence IS NOT NULL AND status = 'sent'`, y vuelven al cambiar la hora o reactivarlas. `downgrade` **con pérdida**: cada serie queda como un recordatorio único en su próxima fecha y sus días como recordatorios sueltos. |
| `20261229_1200_tasks_completed_at.py` | `a4c7e1f93b26` | `5d2c8b7e4f13` | Agrega `completed_at` (`TIMESTAMPTZ`, nullable, sin default) a la tabla **operativa** `tasks` (no sagrada): cuándo se completó, para que `GET /v1/recap` cuente solo lo de hoy. Sin backfill: de las que ya estaban hechas no se sabe, quedan en `NULL` y no aparecen como de hoy. Arranca con `SET LOCAL lock_timeout = '5s'`. Va **antes** que el código nuevo; una API anterior convive con ella. `downgrade` **con pérdida**: se pierde cuándo se completó cada tarea (su estado queda). |
| `20261229_1300_tasks_position.py` | `c81f5a2d6e47` | `a4c7e1f93b26` | Agrega `position` (`INTEGER`, nullable, sin default) a la tabla **operativa** `tasks` (no sagrada): el orden a mano de los pendientes (`POST /v1/tasks/reorder`). Sin backfill: mientras nadie reordene, la lista sale igual que antes. Sin índice ni único (un empate lo resuelven el horario y el `id`). Arranca con `SET LOCAL lock_timeout = '5s'`. Va **antes** que el código nuevo. `downgrade` **con pérdida**: se pierde el orden a mano (las tareas quedan). |
| `20261229_1400_calendar_events_notes_meeting_url.py` | `e39b7d4c1a58` | `c81f5a2d6e47` | **HEAD.** Agrega `notes` (`TEXT`) y `meeting_url` (`VARCHAR(2048)`), las dos nullable sin default, a la tabla **operativa** `calendar_events` (no sagrada): notas y enlace de la reunión de los eventos creados en Ynara (los de Google quedan en `NULL`, ADR-041). Sin backfill. Arranca con `SET LOCAL lock_timeout = '5s'`. Va **antes** que el código nuevo. `downgrade` **con pérdida**: se pierden las notas y los enlaces (los eventos quedan). |

## Migraciones peligrosas

Drops, renames, type changes con data — documentar en el commit + tener
plan de rollback escrito en el PR.

**Índices a escala (`CREATE INDEX` sin `CONCURRENTLY`):** las migraciones de
índices (`20260620`, `20260623`, `20260624_*`) usan `CREATE INDEX` simple, que
toma un lock de escritura sobre la tabla mientras construye el índice. Para el MVP
las tablas son chicas y el build es instantáneo, así que es seguro. **A escala**
(tablas de memoria con millones de filas) un `CREATE INDEX` bloquearía las
escrituras durante el build: migrar esos índices a `CREATE INDEX CONCURRENTLY`
(que NO bloquea, pero NO puede correr dentro de una transacción → `op.create_index(...,
postgresql_concurrently=True)` + `op.get_context().autocommit_block()` o una
migración fuera de transacción). Decisión consciente, no olvido (auditoría SEC-R4-02).

## Cómo crear

```sh
cd apps/backend
uv run alembic revision --autogenerate -m "descripcion corta"
```

Revisar el archivo generado. **Casi siempre hay que editarlo a
mano** — `autogenerate` se equivoca con índices vectoriales, tipos
custom, etc.

## Cómo aplicar

```sh
uv run alembic upgrade head     # aplicar hasta el último
uv run alembic upgrade +1       # aplicar solo la siguiente
```

## Cómo rollback

```sh
uv run alembic downgrade -1     # bajar uno
uv run alembic downgrade <rev>  # bajar a revisión específica
```

## Verificar antes de mergear

> ⚠️ El roundtrip `downgrade` **destruye datos**: corré estos comandos SOLO contra
> una DB de tests (`TEST_DATABASE_URL`, p.ej. `localhost:5433/ynara_test`), **nunca**
> contra el `DATABASE_URL` de dev. Por default ese `DATABASE_URL` apunta a la DB
> **local** (`localhost:5433/ynara_dev`); el riesgo de tocar prod aplica solo si se
> cambió manualmente a la Supabase de prod (OPCION B del `.env.example`). `env.py`
> apunta el roundtrip a `TEST_DATABASE_URL` justamente para evitarlo en cualquier caso.

```sh
uv run alembic check            # ¿el modelo coincide con la última migración?
uv run alembic upgrade head     # ¿corre sin errores?
uv run alembic downgrade -1     # ¿el downgrade corre sin errores?
uv run alembic upgrade head     # subir de nuevo
```

## Nota Supabase (fase MVP)

Durante la fase MVP, las migraciones se aplican contra Supabase.

- Antes de la primera migración con embeddings, verificar que
  Supabase tenga la extensión `pgvector` habilitada en el dashboard
  (Database → Extensions → vector).
- `gen_random_uuid()` requiere la extensión `pgcrypto`. Habilitarla
  desde el dashboard o crearla en una migración inicial:
  `op.execute('CREATE EXTENSION IF NOT EXISTS "pgcrypto"')`.
- Supabase tiene un límite de conexiones (~15 en free tier). Usar
  `DATABASE_POOL_SIZE` razonable y considerar usar el pooler
  transaccional para producción.

En V2 (Postgres self-hosted), estas notas dejan de aplicar.

## Convención de imports en migraciones

- Importar `op` y `sa` siempre.
- Importar `pgvector.sqlalchemy.Vector` cuando se use.
- **No** importar modelos del proyecto desde migraciones — las
  migraciones tienen que ser estables aunque cambien los modelos.

## Index HNSW

Para columnas `VECTOR(...)`, índice HNSW:

```python
op.execute("""
    CREATE INDEX semantic_memory_embedding_hnsw_idx
    ON semantic_memory
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64)
""")
```

`m` y `ef_construction` son tunables; los valores arriba son un
default razonable para hasta unos cientos de miles de vectores.
