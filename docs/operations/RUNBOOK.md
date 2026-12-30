# RUNBOOK.md — Incidentes y respuesta

> "Algo se rompió en producción, ¿qué hago?". Esta guía.

## Severidades

- **S0**: producción caída para todos los usuarios.
- **S1**: feature crítica rota (login, chat, memoria) para un subset.
- **S2**: degradación parcial, sin pérdida de datos.
- **S3**: feature secundaria rota, no urgente.

## Contactos

<!-- TODO: completar -->
- On-call principal: @MateoGs013
- On-call secundario: @bygama
- DBA (memoria): @querques20

## Comandos rápidos

| Qué | Cómo |
|-----|------|
| Health del backend | `curl https://api.ynara.app/v1/health` |
| Logs backend (VPS) | `docker compose logs -f api` |
| Logs Celery | `docker compose logs -f worker` |
| Estado de los proveedores de IA | Panel admin → System Health, o `GET /v1/admin/system` con JWT de admin: bloque `ai`, un `status` (`ok` / `down` / `unconfigured`) por proveedor y otro para embeddings |
| Logs de la IA | Ver el comando de abajo |
| Estado de la DB | `psql $DATABASE_URL -c "SELECT now();"` |
| Backup ad-hoc | Cifrado y con `pipefail`, como en el paso 3 de "Aplicar migraciones antes de levantar la API" |

Logs de la IA de la última media hora, en `api` y `worker` (sin contenido
de usuario: solo nombres de proveedor, clases de error e ids, regla #4a):

```sh
docker compose logs --since 30m api worker | grep -E 'llm:|route degrado|memory (search|update):|consolidate_|memory_engine:'
```

### Formato de los logs de `api`

Los workers de gunicorn de `api` escriben cada línea como un JSON con
`ts` (UTC), `level`, `logger`, `message` y `request_id`; si hubo una
excepción, también `exc_type` y `traceback` (solo los frames, nunca el
mensaje de la excepción, regla #4a). El traceback trae también los
frames de cada causa, tanto de `raise ... from` como de una excepción
lanzada mientras se manejaba otra. El access log y las líneas de
handshake de WebSocket salen con el mismo formato y sin query string.
Siguen en texto el proceso maestro de gunicorn, las primeras líneas de
cada worker (antes de cargar la app) y el `worker` de Celery.

- **Nivel**: `LOG_LEVEL` en `apps/backend/.env` (`DEBUG`, `INFO`,
  `WARNING`, `ERROR` o `CRITICAL`; default `INFO`). Gobierna los logs del
  backend (logger `app`); las librerías de terceros quedan en `WARNING`.
  Para subirlo durante un incidente: cambiar la variable y
  `docker compose up -d api`.
- **Id del pedido**: toda respuesta trae `X-Request-ID`. Si el cliente
  manda uno válido (hasta 64 caracteres de `A-Z a-z 0-9 . _ -`), se
  respeta; si no, se genera. Con ese id se filtran las líneas de un
  pedido:

```sh
docker compose logs --since 30m api | grep '"request_id": "<id>"'
```

Un 500 no manejado no lleva el header y su línea sale con `request_id`
nulo: para esos casos, el evento de Sentry.

## Escenarios comunes

### Backend no responde

1. `curl https://api.ynara.app/v1/health` → si no llega, problema de
   Cloudflare Tunnel o del proceso.
2. SSH a VPS: `docker compose ps`.
3. Si `api` está down: `docker compose logs api | tail -200`.
4. Restart: `docker compose restart api`.
5. Si persiste, rollback al tag anterior (ver `DEPLOY.md`).

### Proveedor de IA lento o caído

> **Aplica con `LLM_BACKEND=api`.** En dev y CI el backend usa
> `FakeLlmClient` (`LLM_BACKEND=fake`) y este escenario no aplica.

**Cómo responde el backend.** La cadena es principal → respaldo →
respuesta degradada, en el orden de `LLM_PROVIDERS` (ADR-028 D2). Cada
request a un proveedor espera hasta 20 s, con 3 intentos y 90 s de
presupuesto para toda la cadena. Cada proveedor tiene su circuit breaker
(y otro por cada clave opcional con modelo propio, ADR-044 D7), por
proceso: se abre después de 5 fallas seguidas por caída (timeout, 5xx o
error de conexión) y a los 30 s deja pasar una prueba. El chat nunca ve
el error: si se agota la cadena, responde el texto degradado
(`finish_reason="degraded"`).

**Síntomas.** Respuestas degradadas en el chat, y en los logs de `api`:
`llm: candidato <name> descartado (<Clase>)`,
`llm: presupuesto agotado, respuesta degradada` o
`llm: sin candidatos disponibles, respuesta degradada`.

1. Ver el estado de cada proveedor en System Health. `down` es que el
   sondeo de salud (`GET /models` con la credencial, 5 s) no dio 200: el
   proveedor está caído o lento, o rechazó la credencial. Con un proveedor
   caído, la página tarda hasta ese timeout.
2. La clase en `descartado (<Clase>)` dice qué pasa:
   - `LlmTimeoutError`: el proveedor está lento.
   - `LlmUnavailableError`: 5xx o sin conexión.
   - `LlmRateLimitError`: cuota agotada (ver "Cuota del proveedor agotada
     (429)").
   - `LlmAuthError`: credencial rechazada (ver "Rotar la credencial de un
     proveedor de IA").
3. Revisar la página de estado del proveedor.
4. Si cae el principal y el respaldo responde, no hace falta tocar nada: el
   tráfico pasa solo al respaldo y vuelve cuando el breaker del principal
   lo deja probar. Si el principal está lento sin llegar a caer, cada turno
   paga su espera antes del respaldo: pasarlo a mano (ver "Pasar al respaldo
   a mano").
5. Si caen todos, el chat sigue respondiendo degradado. Avisar en la app y
   esperar, o sumar otro proveedor a la lista (con las compuertas de ADR-028
   cumplidas para ese proveedor).

**Consolidación de memoria.** El worker no degrada: ante una caída o un
429, las tasks `consolidate_turn` y `consolidate_session` se reintentan
hasta 5 veces, con backoff exponencial y jitter (base de 30 s, tope de
10 min). En los logs de `worker`, `<task>: falla transitoria ... se
reintenta`. Si se agotan, queda `<task>: reintentos agotados user=<id>
session=<id>` y la task termina sin error:

- `consolidate_turn` no se puede reencolar, porque lleva el texto del
  turno y ese texto no queda en los logs (regla #4a). Ese turno no suma
  hechos ni preferencias, pero el resumen episódico de la sesión lo
  cubre.
- `consolidate_session` sí: lleva solo ids, es idempotente (un episodio por
  sesión) y los turnos crudos no se purgan hasta que el episodio se crea o
  pasan 8 días desde el `ended_at` de la sesión (ver abajo).
  Las sesiones cerradas sin episodio se cuentan en el `backlog` de
  consolidación (panel admin → Salud del Moat). Cuando el proveedor
  vuelva, reencolar cada una con el `mode` de su fila en `sessions` (de él
  dependen la marca de sensible y la retención del episodio):

  ```sh
  docker compose exec worker uv run celery -A app.workers.celery_app \
    call workflows.consolidate_session \
    -k '{"user_id": "<uuid>", "session_id": "<uuid>", "mode": "<modo>"}'
  ```

Las sesiones de chat se cierran solas: el beat `close_idle_sessions` corre
cada 5 minutos y cierra las que llevan `SESSION_IDLE_CLOSE_MINUTES` (30)
más 15 minutos sin turnos. Cada cierre encola un `consolidate_session`, o
sea una llamada al modelo, salvo las sesiones sin turnos y las que
terminaron hace más de 7 días, que se cierran sin episodio: no cuentan
en el `backlog` y no se reencolan, porque el episodio se fecharía hoy y
volvería como un recuerdo reciente. Cierra como mucho 100 por corrida,
así que la primera corrida tras el deploy drena de a poco las sesiones
abiertas viejas. En los logs de `worker` queda
`close_idle_sessions: closed=<n>`.

Los turnos crudos de una sesión se borran al consolidarla. Los de las
que no se consolidaron (más de 7 días al cerrarse, o con la
consolidación fallida) los borra el beat diario `purge_stale_turns`
8 días después del `ended_at`, que en un cierre por inactividad es la
última actividad, no la hora del cierre: pasado ese plazo la sesión ya
no se puede reencolar. **En el primer deploy**, eso significa que las
conversaciones cuya última actividad tiene más de 8 días pierden sus
turnos crudos sin episodio en la primera corrida. En los logs de
`worker` queda `purge_stale_turns: deleted=<n>`. Si la corrida falla
(por ejemplo, un backlog grande que llega al soft time limit), el error
dice cuántos alcanzó a borrar como mínimo (`al menos <n> borrados
antes del fallo`). Si llega al hard limit, Celery loguea que lo superó
pero no queda el conteo. En los dos casos lo borrado queda y la
corrida del día siguiente sigue desde ahí.

### Cuota del proveedor agotada (429)

**Síntomas.** `llm: candidato <name> descartado (LlmRateLimitError)` en
los logs de `api`, y respuestas degradadas si el respaldo tampoco tiene
cuota. En el worker, `falla transitoria ... LlmRateLimitError, se
reintenta`.

**Cómo responde el backend.** Un 429 no abre el breaker. Con un respaldo
disponible, el backend espera y reintenta el mismo proveedor solo si
`Retry-After` pide hasta 5 s y la espera entra en el presupuesto; si no,
pasa al respaldo sin esperar. Sin respaldo, espera lo que pida
`Retry-After` (o un backoff, si no lo manda) mientras entre en el
presupuesto, y si no entra, la respuesta sale degradada. La consolidación
lo reintenta como cualquier caída (ver arriba).

1. Ver en el panel del proveedor el uso contra la cuota (requests y tokens
   por minuto, gasto del día).
2. Bajar la presión de la consolidación, que es la que más llama: menos
   procesos del worker con `CELERY_CONCURRENCY`
   ([`infra/prod/README.md`](../../infra/prod/README.md#concurrencia-del-worker-de-celery)).
3. Pedir más cuota o subir de plan. Mientras tanto, si el respaldo tiene
   margen, ponerlo primero (ver "Pasar al respaldo a mano").

### Rotar la credencial de un proveedor de IA

Para una rotación programada, la baja de alguien con acceso o una
credencial expuesta. Si se expuso, revocarla primero en el proveedor:
mientras tanto el chat pasa al respaldo, o responde degradado si no hay
otro proveedor.

1. Generar la credencial nueva en el panel del proveedor, sin revocar
   todavía la vieja.
2. Reemplazar el valor en `apps/backend/.env` de la VPS:
   `LLM_API_KEY_<NAME>` (el `name` del proveedor en mayúsculas) o
   `EMBEDDING_API_KEY`. Nunca en el repo, en un ticket ni en un chat
   (regla #2).
3. Recrear los contenedores que leen ese archivo:
   `docker compose -f infra/docker/docker-compose.yml up -d --force-recreate api worker beat`. Un `restart`
   no alcanza: sigue con el entorno viejo.
4. Verificar en System Health que el proveedor quede en `ok` y que los
   logs no muestren `descartado (LlmAuthError)`.
5. Revocar la credencial vieja en el proveedor.

Una credencial rechazada (401/403) no se reintenta: el backend pasa directo
al respaldo y lo loguea como `llm: candidato <name> descartado
(LlmAuthError)`. No abre el breaker, así que cada turno vuelve a probar
primero ese proveedor. Si todos rechazan la credencial, la consolidación
descarta el turno sin reintentar (`memory_engine: extraccion descartada
(LlmAuthError)`): conviene rotar enseguida.

### Pasar al respaldo a mano

El paso al respaldo es automático cuando el principal cae. Forzarlo sirve
cuando el principal está lento sin llegar a caer, cuando se agotó su cuota
o cuando el proveedor cambió el modelo que está detrás de un alias.

1. Reordenar `LLM_PROVIDERS` en `apps/backend/.env`: el primero de la
   lista es el principal. Para sacar un proveedor, borrar su entrada.
2. Cada proveedor que quede en la lista necesita su `LLM_API_KEY_<NAME>`:
   si falta una, el backend no arranca (ADR-028 D7).
3. `docker compose -f infra/docker/docker-compose.yml up -d --force-recreate api worker beat`.
4. Verificar en System Health el orden nuevo (el primero es el principal)
   y el estado de cada proveedor.

Volver al orden original cuando el principal se normalice. El respaldo
tiene que cumplir las mismas compuertas de ADR-028 que el principal antes
de recibir datos reales.

### Proveedor de embeddings caído

Los embeddings no tienen respaldo: hay un solo `EMBEDDING_BASE_URL`.

**Síntomas.** En System Health, `embeddings` en `down`. `/v1/chat` y
`/v1/chat/stream` responden el texto degradado (`finish_reason="degraded"`)
en los cinco modos: la búsqueda en la memoria embeddea el
mensaje antes de armar el contexto y, si falla, el turno degrada sin
llamar al modelo (`route degrado al recuperar la memoria: <Clase>` en los
logs de `api`).
`GET /v1/memory/search` responde 503
(`memory search: embeddings no disponibles: <Clase>`), con `Retry-After`
si el 429 del proveedor lo trajo. Editar un hecho
(`PATCH /v1/memory/semantic/{ref}`) también responde 503 con el mismo
detail neutro (`memory update: embeddings no disponibles: <Clase>`),
porque re-embeddea el contenido nuevo.

1. Confirmar en System Health y en la página de estado del proveedor.
2. La consolidación reintenta sola las caídas y los 429 del embedder (ver
   "Proveedor de IA lento o caído").
3. Si es una credencial rechazada, rotar `EMBEDDING_API_KEY` (ver "Rotar
   la credencial de un proveedor de IA"). Ese error no se reintenta:
   `consolidate_turn` saltea las operaciones de memoria que necesitan
   embedding (`memory_engine: op ... revertida (savepoint), skip`) y
   `consolidate_session` no crea el episodio
   (`consolidate_session: fallo ... LlmAuthError`). Esas sesiones se
   reencolan después de rotar, como en "Proveedor de IA lento o caído".
4. Cambiar de proveedor de embeddings exige el mismo modelo
   (`BAAI/bge-m3`, 1024 dimensiones): otro modelo obliga a re-embeddear la
   memoria guardada (ADR-028 D4).

### Worker Celery atascado

1. `docker compose logs worker | tail -200`.
2. Inspeccionar cola: `redis-cli -u $REDIS_URL LLEN celery`.
3. Restart: `docker compose restart worker`.

### Redis caído o degradado

**Síntoma:** `/v1/health/ready` devuelve **503** con `checks.redis.ok=false`.

**Impacto:** la auth pasa a **fail-open** (desde #63 Redis es el store de
blocklist de tokens + rate-limit de login). Con Redis caído:

- La **revocación anticipada** (logout / refresh single-use) se desactiva:
  los tokens valen hasta su `exp` (un logout previo no surte efecto hasta
  que el token expire).
- El **rate-limit** de `/auth/token` y `/auth/register` se desactiva (sin
  throttling aplicativo).

La auth **sigue funcionando** (degrada al baseline JWT-stateless); Celery sí
se ve afectado (broker/result backend).

**Acción:**

1. Verificar el estado: `redis-cli -u $REDIS_URL PING` (espera `PONG`).
2. Reiniciar/verificar Redis: `docker compose restart redis` (VPS) o revisar
   el panel de Upstash si es gestionado.
3. Confirmar recuperación: `/v1/health/ready` vuelve a **200** con
   `checks.redis.ok=true`.

### Revocar la sesión activa de un usuario

Para invalidar la sesión de **un** usuario sin rotar el `JWT_SECRET` global:

1. `POST /v1/auth/logout` con el JWT del usuario (`Authorization: Bearer
   <access>`; opcionalmente su `refresh_token` en el body).
2. El backend revoca la FAMILIA completa de esa sesión (desde #142: todos los
   tokens del mismo `sid` — access, refresh y rotaciones futuras — dejan de
   servir aunque no hayan expirado); para tokens pre-#142 sin `sid`, revoca solo
   el `jti` del access (compat). Requiere Redis arriba; fail-open si cae.

> Requiere Redis arriba (si está caído, la auth está en fail-open y la
> revocación no surte efecto — ver "Redis caído o degradado"). Para revocar
> **todas** las sesiones de golpe, rotar `JWT_SECRET` (ver "Secret expuesto
> en commit").

### Aplicar migraciones antes de levantar la API

El deploy no corre migraciones solo: `alembic upgrade head` es un paso
manual, con confirmación humana (regla #1), entre el `pull` de la imagen
nueva y el `up -d` (paso 5 del deploy en [`DEPLOY.md`](./DEPLOY.md)). La
migración corre con la imagen nueva, en un contenedor efímero del servicio
`api`: usa el mismo `env_file` (`apps/backend/.env`) y no toca los
contenedores que están sirviendo.

Antes de empezar: `BACKEND_IMAGE_TAG` exportada en la shell con el SHA a
desplegar y la imagen ya bajada (`pull`), como en los pasos 3 y 4 del
deploy. `infra/docker/.env` sigue con el tag que está corriendo hasta que
la migración sale bien. Salvo el backup, que puede ir en otra máquina,
todos los comandos van desde la raíz del repo en la VPS y en esa misma
sesión. Compose interpola el archivo entero, así
que `REDIS_PASSWORD` tiene que estar en `infra/docker/.env` aunque la
migración no use Redis.
`--no-deps` evita levantar Redis y el resto de los servicios: la migración
solo necesita la DB.

Si el `export` se perdió (una sesión SSH nueva, otra terminal, `sudo`),
`run` usa el tag de `infra/docker/.env`: la imagen vieja ve su propio
head, la DB parece al día y el paso 6 del deploy levanta la imagen nueva
sin migrar. Por eso, antes del paso 1 y otra vez antes del paso 5,
confirmar qué imagen resuelve compose:
```sh
docker compose -f infra/docker/docker-compose.yml config --images | grep ynara-backend   # tiene que terminar en :<sha-a-desplegar>
```
Si muestra otro tag, frenar y volver al paso 4 del deploy.

1. **Chequear a qué DB apunta el contenedor.**
   `alembic/env.py` prefiere `TEST_DATABASE_URL` sobre `DATABASE_URL`, así
   que esa variable no tiene que existir en el entorno del contenedor. El
   primer comando dice si está definida sin mostrar su valor; el segundo
   muestra solo el puerto de `DATABASE_URL`:
   ```sh
   docker compose -f infra/docker/docker-compose.yml run --rm --no-deps api sh -c 'test -z "$TEST_DATABASE_URL" && echo "sin TEST_DATABASE_URL" || echo "TEST_DATABASE_URL definida: frenar"'
   docker compose -f infra/docker/docker-compose.yml run --rm --no-deps api uv run python -c '
   import os
   from urllib.parse import urlsplit
   u = os.environ.get("DATABASE_URL", "")
   try:
       port = urlsplit(u).port or 5432
   except ValueError:
       port = None
   print(f"puerto {port}" if u and port else "DATABASE_URL vacía o mal formada: frenar")
   '
   ```
   El puerto sale de la URL como lo lee la app (`app/core/deps.py`); sin
   puerto en la URL, es el 5432. Una URL mal formada no se muestra: el
   error de Python podría traer un pedazo de la contraseña. Tiene que ser el session pooler de
   Supabase (5432), la conexión del MVP. Con el transaction pooler
   (6543), frenar: la app desactiva la caché de
   prepared statements de asyncpg (`app/core/deps.py`), que ese pooler
   no soporta, y `alembic/env.py` no, así que la migración puede fallar.
2. **Ver qué falta aplicar.**
   ```sh
   docker compose -f infra/docker/docker-compose.yml run --rm --no-deps api uv run alembic current
   docker compose -f infra/docker/docker-compose.yml run --rm --no-deps api uv run alembic heads
   docker compose -f infra/docker/docker-compose.yml run --rm --no-deps api uv run alembic history -r current:head
   ```
   Si `current` ya es el head, no hay migración: seguir con el paso 6 del
   deploy.
3. **Backup** antes de tocar el esquema, desde una máquina con `pg_dump` y
   `gpg`. Va cifrado (`SECURITY.md`, backups cifrados) y con `pipefail`,
   para que un `pg_dump` que falla no termine con salida 0 y un backup
   vacío:
   ```sh
   (
     set -o pipefail
     export GPG_TTY=$(tty)   # para que gpg pida la passphrase por SSH
     F=backup-pre-migracion-$(date +%F-%H%M).sql.gz.gpg
     pg_dump "$DATABASE_URL" | gzip | gpg --symmetric --cipher-algo AES256 -o "$F" && echo "backup ok: $F" || { echo "backup falló"; rm -f "$F"; }
   )
   ```
   Pegar el bloque entero: corre en una subshell, así `pipefail` vale
   para el pipe aunque la shell no lo tenga activo. Seguir solo si
   imprime `backup ok`. `$DATABASE_URL` va en formato libpq
   (`postgresql://`, sin `+asyncpg`). La URL con la contraseña se ve en
   `ps` mientras corre: en una máquina compartida, pasar la contraseña por
   `~/.pgpass` y sacarla de la URL. La passphrase de `gpg` no se guarda
   junto al backup.
4. **Confirmación humana.** Antes de aplicar, pasarle al on-call la
   revisión actual, el head y la lista del paso 2, y avisar que el backup
   está hecho. Sin un OK explícito, no se aplica. Si alguna migración toca
   tablas sagradas (memoria o `audit_log`), tuvo que entrar con la
   aprobación de la regla #3 en su PR; si no la tuvo, frenar.
5. **Aplicar**, después de repetir el chequeo de la imagen de arriba:
   ```sh
   docker compose -f infra/docker/docker-compose.yml run --rm --no-deps api uv run alembic upgrade head
   ```
6. **Verificar** que `alembic current` (paso 2) muestre el head y recién
   ahí seguir con el paso 6 del deploy: fijar el tag en
   `infra/docker/.env` y `up -d`.

**Si falla:**

- No hacer `up -d` con la imagen nueva: `unset BACKEND_IMAGE_TAG`, así
  esa sesión vuelve al tag de `infra/docker/.env`, que no cambió. Los
  contenedores que están corriendo siguen con el código anterior y no
  se tocaron.
- No pegar la salida completa en issues ni chats: un error de la DB puede
  traer SQL con datos. Para el reporte alcanza con la revisión, el nombre
  de la migración y la clase del error.
- Ver en qué revisión quedó la DB con `alembic current`. Cada migración
  confirma sola (`transaction_per_migration` en `env.py`): si falla una,
  Postgres revierte esa y las anteriores quedan aplicadas. Lo esperable es
  la revisión de la última que salió bien, que puede no ser la de antes
  del `upgrade`.
  - **`current` coincide con el esquema** (están los cambios hasta esa
    revisión y ninguno de la que falló): no hay nada que deshacer.
    Corregir la migración que falló por PR, publicar una imagen nueva y
    repetir desde el paso 1 (con su SHA): `upgrade head` sigue desde donde
    quedó. El código anterior puede seguir corriendo mientras tanto si las
    que se aplicaron son aditivas.
  - **`current` no coincide con el esquema:** pasa si la migración corre
    algo fuera de la transacción (por ejemplo un `CREATE INDEX
    CONCURRENTLY`) o si alguien tocó el esquema a mano. Tratarlo como S1,
    avisar al DBA y no correr `alembic downgrade` en producción sin review:
    el downgrade puede borrar datos y, si toca tablas sagradas, necesita la
    aprobación de la regla #3. Si hay que volver atrás, se decide entre
    downgrade revisado o restaurar el backup del paso 3.
- Fallas antes de tocar la DB:
  - El contenedor no arranca por la config: `get_settings()` aplica el mismo
    fail-fast que la app (ver "App no arranca por la config de IA").
  - No conecta a la DB: ver "DB Supabase lenta o caída".
  - `Can't locate revision`: la DB está en una revisión que la imagen no
    conoce. Suele ser un `BACKEND_IMAGE_TAG` más viejo que el último
    deploy: revisar el tag antes de seguir.

### Orden de publicación

Cuando un cambio toca más de una pieza: **migraciones, worker, API, web**.
Cada una sale cuando la anterior ya está arriba, porque la que va después
usa lo que trae la de antes.

1. **Migraciones.** El código nuevo lee columnas que el esquema viejo no
   tiene. Al revés no hay problema si son aditivas: el código viejo las
   ignora.
2. **Worker** (y `beat`). La API nueva encola tareas con argumentos que el
   worker viejo no conoce: esas tareas fallan y no se reintentan. Pasa con
   el mail para recuperar la contraseña: la API responde 202 y el mail no
   llega. El worker nuevo sí acepta lo que encoló la API vieja.
3. **API.** La web nueva llama a endpoints y manda campos que la API vieja
   rechaza (404 o 422).
4. **Web.**

En la VPS con compose, el paso 6 del deploy se parte en dos:
```sh
docker compose -f infra/docker/docker-compose.yml up -d --no-deps worker beat
docker compose -f infra/docker/docker-compose.yml logs --tail 20 worker   # esperar "ready"
docker compose -f infra/docker/docker-compose.yml up -d
```
En Coolify un *Redeploy* cambia worker y API juntos, antes de migrar: correr
las migraciones enseguida y publicar la web al final.

Para volver atrás, el orden es el inverso: web, API, worker. Las migraciones
no se deshacen.

### App no arranca (RuntimeError del guard anti-prod)

El backend tiene un guard (`app/core/db_guard.py`) que aborta el boot
si `DATABASE_URL` apunta a Supabase (host de producción) y no se
cumple alguna de las condiciones de seguridad.

**Síntoma:** el proceso termina en el arranque con un `RuntimeError`
que menciona el host que disparó el guard.

**Resolución según contexto:**

1. **Dev local** — no usar `DATABASE_URL` de Supabase. Usar la DB
   local de tests:
   ```sh
   DATABASE_URL=postgresql://postgres:test@localhost:5433/ynara_dev
   ```
2. **Conexión a prod intencionada** (ej.: levantar la app a mano contra
   la DB de producción, sin `ENVIRONMENT=production`, para reproducir un
   problema; una migración no lo necesita, porque Alembic no pasa por el
   guard) — exportar la variable de override antes de arrancar:
   ```sh
   export YNARA_ALLOW_PROD_DB=1
   ```
   Usarlo solo en terminales efímeras y nunca commitear este valor.
3. **Deploy real en producción** — asegurarse de que `ENVIRONMENT=production`
   esté seteado en el entorno del contenedor/proceso.

### App no arranca por la config de IA

Con `ENVIRONMENT=production`, `Settings` frena el arranque de `api`,
`worker` y `beat` si la IA no está configurada (ADR-028 D7). El error dice
qué falta y nunca muestra un valor:

- `LLM_BACKEND tiene que ser 'api' en production` o
  `EMBEDDING_BACKEND tiene que ser 'api' en production`.
- `LLM_PROVIDERS está vacío` (con `LLM_BACKEND=api`, en cualquier entorno).
- `falta la credencial del proveedor: LLM_API_KEY_<NAME>`.
- `falta la configuración del proveedor de embeddings: <variables>`.
- `VOICE_STT_BACKEND, VOICE_TTS_BACKEND no puede ser 'fake' en production`
  (ADR-029): setear cada uno a un proveedor (`openai` o `elevenlabs`) o a
  `off` para apagar la voz.
- `falta la configuración del proveedor de voz: <variables>` (la credencial
  del proveedor elegido o, con el TTS de ElevenLabs,
  `VOICE_ELEVENLABS_VOICE_ID`).

Voz en marcha: muchos 429 `voice_quota_exceeded` en los logs de acceso
(líneas `voice call: ... outcome=quota_exceeded`) son personas que llegaron al
tope diario (`VOICE_DAILY_AUDIO_SECONDS`, `VOICE_DAILY_SPEECH_CHARS`); se
liberan solos a la medianoche de Buenos Aires. Si el tope quedó corto,
subirlo en `apps/backend/.env` y recrear `api`. Muchos `outcome=deadline`
(504) o `outcome=upload_timeout` (408) apuntan a un proveedor lento o a
subidas lentas: ver `VOICE_REQUEST_DEADLINE_S` antes de tocar
`VOICE_TIMEOUT_S`.

Un `.env` de antes de ADR-028 tampoco arranca: `LLM_BACKEND=vllm` y
`EMBEDDING_BACKEND=vllm` ya no son valores válidos (`LLM_SERVING` y las
`RERANKER_*` se ignoran). Corregir `apps/backend/.env` con
`apps/backend/.env.example` como guía y recrear los contenedores
(`docker compose -f infra/docker/docker-compose.yml up -d --force-recreate api worker beat`).

### Mercado Pago caído o el cobro con problemas (ADR-043)

- **Síntomas:** `checkout`, `sync` o `cancel` dan 502 `billing_provider_error`; el webhook da
  503 `billing_provider_unavailable`; `DELETE /v1/users/me` da 503 a una cuenta con una
  suscripción viva. En los logs, `billing ...` con el código de error, nunca el mail.
- **Qué pasa mientras tanto:** nadie pierde Premium (es una fecha, `users.premium_until`, que
  no se acorta), Mercado Pago reintenta el webhook y la reconciliación diaria aplica lo que
  falte. El borrado de una cuenta con suscripción viva no avanza: la persona reintenta.
- **Qué hacer:** confirmar el estado de Mercado Pago; si sigue, apagar las altas con
  `BILLING_ENABLED=false` (la baja sigue andando). **No sacar `MP_ACCESS_TOKEN`** mientras
  haya suscripciones vivas: sin él nadie se puede dar de baja ni borrar la cuenta.
- **Webhooks en 401:** firma o `ts` que no coinciden (ADR-043 D5). Los cobros entran igual
  por `/sync` y la reconciliación; revisar `MP_WEBHOOK_SECRET` y el formato en el sandbox.

### DB Supabase lenta o caída

1. Status page Supabase.
2. Plan de fallback: solo lectura desde un read replica si está
   configurado <!-- TODO: confirmar si lo tenemos -->.
3. Si Supabase está caído > 30 min: comunicación al usuario por la
   app (banner) + waiting room.

### Memoria de un usuario corrupta

1. Snapshot inmediato: `pg_dump --table=semantic_memory --table=episodic_memory --table=procedural_memory $DATABASE_URL > snapshot.sql`.
2. Identificar el `user_id` afectado.
3. **NO** tocar las tablas sin review humano explícito (regla #3:
   1 aprobación humana además del operador). Crear ticket de
   seguridad inmediato.

### Secret expuesto en commit

1. Rotar el secret inmediatamente. Si es la credencial de un proveedor de
   IA, ver "Rotar la credencial de un proveedor de IA".
2. Forzar logout de sesiones existentes si era JWT secret. Rotar
   `JWT_SECRET` invalida **todos** los tokens de golpe por firma
   (mecanismo primario, no depende de Redis); el blocklist per-`jti`
   (`/v1/auth/logout`, desde #63) es complementario y solo alcanza tokens
   individuales.
3. Borrar el secret del histórico de git (BFG o git filter-repo).
4. Force push solo con autorización explícita (regla #1).
5. Post-mortem.

## Post-mortem template

<!-- TODO: completar template -->

- Timeline.
- Causa raíz.
- Impacto a usuarios.
- Acciones tomadas.
- Acciones preventivas (con dueño + fecha).
