# MEMORY.md — Modelo de memoria de Ynara

Memoria es el core del producto. Esta doc cubre **qué se guarda**,
**cuánto vive**, **quién puede tocarla** y **qué derechos tiene el
usuario**.

## Las 3 capas

### Semántica
- Qué: hechos persistentes sobre el usuario.
- Cómo se guarda: storage propio (engine in-house, [ADR-010](../architecture/adrs/ADR-010-memory-architecture-v2.md))
  en `semantic_memory` — `content` cifrado AES-256-GCM + embedding
  bge-m3 (1024-dim) en claro sobre pgvector.
- Cuánto vive: indefinido hasta que el usuario lo borre.
- Quién la actualiza: solo el alias `agente` (modos Productividad +
  Memoria, y la consolidación), siempre vía Celery async.

### Episódica
- Qué: resúmenes de conversaciones pasadas, recuperables por
  contexto.
- Cómo: tabla `episodic_memory` con embedding del resumen + JSONB
  con metadata (modo, duración, tópicos).
- Cuánto vive: 12 meses por defecto, configurable por el usuario.
- Quién la actualiza: el alias `agente` al cerrar sesión (async Celery).

### Procedural
- Qué: preferencias y patrones de comportamiento del usuario.
- Cómo: tabla `procedural_memory` con JSONB estructurado.
- Cuánto vive: indefinido. Decae si el patrón deja de observarse.
- Quién la actualiza: el alias `agente` vía pipeline de Celery +
  heurísticas.

Detalle de tablas en `apps/backend/docs/MODELS.md`.

## Reglas duras

1. **Solo el alias `agente` escribe memoria.** `conversacional` nunca,
   por diseño.
2. **Consolidación asíncrona.** La extracción/escritura nunca está en
   el path de respuesta al usuario.
3. **Tablas sagradas.** `semantic_memory`, `episodic_memory`,
   `procedural_memory` solo se tocan con tests + 1 aprobación humana
   explícita (regla #3 de `AGENTS.md`).
4. **Datos del usuario con reglas** (regla #4 de `AGENTS.md`). Nunca
   en logs. La memoria se guarda en la infraestructura de Ynara, y para
   usarla pasa por los proveedores de IA
   ([ADR-028](../architecture/adrs/ADR-028-inferencia-por-api.md)): el contexto de
   memoria del turno va al modelo que responde, el turno que se
   consolida va al alias `agente`, y lo que se guarda o se busca se
   embeddea con el proveedor de embeddings. A cada llamada va solo lo
   que esa llamada necesita, y hasta cerrar las compuertas de ADR-028
   los proveedores reciben solo datos sintéticos.

## Derechos del usuario

El usuario puede:

- **Ver toda su memoria.** `GET /v1/memory` es paginado (`limit` ∈
  `[1, 100]`, default 50; `offset` ≥ 0) y devuelve `items` + `total` por
  rama. Sin `?layer=` responde **agrupado** por las 3 capas
  (`MemoryGroupedResponse`); con `?layer=<capa>` devuelve solo la página
  de esa capa.
- **Editar entradas individuales.** `PATCH /v1/memory/{layer}/{ref}`
  (`ref` = UUID para semantic, `key` para procedural). La capa
  `episodic` **no se edita**: `PATCH` sobre episódica devuelve **405**
  (el resumen lo genera el worker de consolidación; se borra o se
  regenera, no se reescribe a mano).
- **Borrar entradas individuales.** `DELETE /v1/memory/{layer}/{ref}`
  (`ref` = UUID para semantic/episodic, `key` para procedural) → **204**
  sin body.
- **Borrar todo.** `POST /v1/memory/wipe?dry_run=true` (preview read-only:
  cuenta las 3 capas, no muta) + `POST /v1/memory/wipe` (execute
  destructivo con `confirm` per-layer; **409** si los conteos no matchean
  el estado actual, **422** si falta el confirm). **No existe** un
  `GET /v1/memory/wipe`: el preview vive en el POST a propósito, para que
  ningún prefetch o crawler toque la superficie destructiva.
  Script equivalente: `scripts/reset-memory.sh`.
- **Pausar.** Activar modo "no escribas memoria" temporalmente.
  *(pendiente — feature futura con su propia columna en `users` + un endpoint
  dedicado `PATCH /v1/memory/settings`; es distinto de la retención sensible, que
  se configura por `PATCH /v1/users/me`.)*
- **Exportar.** `GET /v1/memory/export` devuelve en JSON las tres capas
  de memoria, descifradas. El export de toda la cuenta (perfil, memoria,
  sesiones, turnos que todavía no se borraron, agenda, tareas,
  recordatorios y dispositivos) es `GET /v1/users/me/export`. Script:
  `scripts/export-user-data.sh` (la cuenta; `--memory-only` para solo la
  memoria).

## Audit log

Cada operación sobre memoria queda registrada:
- Timestamp UTC.
- `user_id`.
- Operación: read / write / update / delete.
- Origen: modelo + modo activo + tool si aplica. El modelo queda como
  el id que informó el proveedor (`origin_model_id`, por
  [ADR-028](../architecture/adrs/ADR-028-inferencia-por-api.md)), o el
  alias si el cliente no informa uno; con un modelo propio para la
  consolidación, solo el nombre de esa clave
  ([ADR-044](../architecture/adrs/ADR-044-un-modelo-por-modo.md)). Las entradas de antes guardan el
  enum `qwen`/`gemma` en `origin_model`: la consolidación, que corre con
  el alias `agente`, escribía `qwen`.
- Hash de la entrada afectada.

Retención del audit log: 24 meses, **enforced**. La purga la corre el
worker Celery `purge_audit_log` (`app/workflows/audit_retention.py`,
`AUDIT_RETENTION_DAYS = 730`), agendado mensualmente en el beat schedule
(`purge-audit-log-monthly` en `app/workers/celery_app.py`): borra las
filas de `audit_log` con `created_at` anterior al cutoff. El umbral vive
en el worker (no en `ynara.config.json`).

## Borrado físico vs lógico

- Borrado por el usuario es **borrado físico**. Se ejecuta `DELETE`
  en SQL, no soft-delete.
- Backup más reciente puede contener la entrada borrada durante
  hasta 30 días — política comunicada explícitamente en la UI.

## Políticas operacionales

Las tres decisiones operacionales de memoria (decay, retention
diferenciada, encriptación a nivel campo) están cerradas en
[`ADR-007`](../architecture/adrs/ADR-007-memory-decay-retention-encryption.md).
Resumen:

### Decay en procedural memory

Decay exponencial con threshold: `confidence *= 0.9` cada 14 días
sin reforzar. Cuando `confidence < 0.3`, la entrada queda `stale=true`
y el router no la inyecta automáticamente — el agente puede preguntar
al usuario antes de actuar. Borrado físico cuando `confidence < 0.1` Y
`last_reinforced_at > 90 días`.

Los 5 thresholds (`decay_interval_days`, `decay_factor`,
`stale_threshold`, `hard_delete_threshold`, `hard_delete_min_days`) son
**config-driven** vía `ynara.config.json[memory]` (no hardcodeados): los
parsea `app/memory/config.py` (mismo patrón fail-fast que
`app/llm/config.py`) y `app/workflows/decay.py` los lee de ahí. Si el
bloque falta o trae valores parciales, el loader cae a los defaults de
ADR-007 D1 (los de arriba), así un config viejo no rompe el job (#211).

### Retention de memoria episódica

Default: 12 meses. Modo **Bienestar**: 6 meses (configurable
1-12 meses por usuario via `PATCH /v1/users/me`, campo `retention_sensitive_days`). Flag
`is_sensitive=true` gatilla audit log diferenciado y export anidado.

### Encriptación a nivel campo

`semantic_memory.content` y `episodic_memory.summary` cifrados con
AES-256-GCM. Key derivada por usuario via HKDF-SHA256 sobre master
key server-side. Embeddings sin cifrar (necesarios para pgvector).
`procedural_memory.value` queda en JSONB plain — son preferencias
no sensibles. Helper: `apps/backend/app/core/crypto.py`.

Detalle completo, alternativas descartadas y mitigaciones en el ADR.

El cifrado protege la base, no el procesamiento: el texto que se manda
a inferir y a embeddear viaja por HTTPS y el proveedor de IA lo procesa
en claro (ADR-028).
