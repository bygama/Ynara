# DEPLOY.md — Deploy de Ynara

## Topología

Ver `docs/architecture/diagrams/deploy-topology.md`.

- **Web** → Vercel (Next.js 16).
- **Mobile** → Expo EAS Build (iOS + Android).
- **Backend** → VPS LATAM sin GPU, detrás de Cloudflare Tunnel.
- **DB** → Supabase (MVP) → Postgres self-hosted (V2).
- **Cache / queue / auth store** → Redis (Upstash o Docker en VPS).
  **Requerido**: además de caché y broker/result de Celery, desde #63 es
  el store de AUTH (blocklist de tokens para logout/refresh + rate-limit
  de login). La auth degrada a fail-open si Redis cae, pero el servicio
  debe estar provisto.
- **Storage** → Cloudflare R2.
- **IA** → proveedores externos por API compatible con OpenAI o por la
  Messages API de Anthropic
  ([ADR-028](../architecture/adrs/ADR-028-inferencia-por-api.md),
  [ADR-031](../architecture/adrs/ADR-031-cliente-nativo-messages-api.md)). El chat,
  el agente y la consolidación de memoria van contra `LLM_PROVIDERS`
  (principal y respaldo) y los embeddings contra `EMBEDDING_BASE_URL`. La
  VPS no sirve modelos: ver [Proveedores de IA](#proveedores-de-ia).

## Pipelines CI/CD

GitHub Actions:
- `.github/workflows/ci.yml` — **Backend CI** scopeada a `apps/backend/**`:
  `ruff check` + `ruff format --check` + `pip-audit` + `pytest` (unit +
  integration con gate de cobertura). No corre typecheck.
- `.github/workflows/ci-web.yml` — **Web CI** scopeada a `apps/web/**` +
  packages compartidos: biome + tsc (typecheck) + vitest + `next build`.
  `apps/mobile` queda **fuera de CI** por ahora (su typecheck falla: los tipos
  de NativeWind no exponen `className`).
- `.github/workflows/deploy-web.yml` — **placeholder** `workflow_dispatch`
  (echo TODO); el deploy real de web lo maneja **Vercel vía Git
  integration** (este slot queda para tareas auxiliares post-deploy).
- `.github/workflows/deploy-mobile.yml` — trigger EAS Build manual
  (workflow_dispatch).
- `.github/workflows/deploy-backend.yml` — build Docker + push +
  deploy a VPS (manual o tag `backend-v*`).

## Web (Vercel)

- Conectar el repo a Vercel apuntando a `apps/web`.
- Variables de entorno desde el dashboard de Vercel.
- Preview por PR automático.
- Production en push a `main`.
- El deploy lo dispara **Vercel vía Git integration**, no GitHub Actions.
  `deploy-web.yml` es un slot manual (`workflow_dispatch`) para tareas
  auxiliares post-deploy (smoke tests, purge de cache, notificaciones).

## Mobile (EAS)

- Build manual con `eas build --profile production --platform all`.
- Submit a stores con `eas submit`.
- Secrets desde el dashboard de EAS (no en el repo).
- Detalle en `apps/mobile/EAS.md`.

## Backend (VPS)

### Build
```sh
docker build -f infra/docker/Dockerfile.backend -t ynara-backend:$(git rev-parse HEAD) .
```

La imagen instala las dependencias con `uv sync --locked --no-dev`: usa
`uv.lock` tal cual y, si el lock falta o quedó desactualizado respecto de
`pyproject.toml`, el build falla (no resuelve de nuevo). La versión de uv
está fijada en el Dockerfile y en el `setup-uv` de `ci.yml`, y es la misma
en los dos.

`deploy-backend.yml` publica cada imagen con dos tags: el SHA del commit
(`:<sha>`) y `:latest`. `latest` se mueve con cada publicación: para
desplegar se usa siempre el SHA, y el rollback vuelve a la imagen que
corría antes del deploy (ver [Rollback](#rollback)).

### Deploy

El compose interpola cinco variables, que toma de la shell o del `.env`
junto a él (`infra/docker/.env`), no del `env_file` de los servicios:
`DOCKER_REGISTRY`, `BACKEND_IMAGE_TAG`, `REDIS_PASSWORD`,
`CELERY_CONCURRENCY` y `CLOUDFLARE_TUNNEL_TOKEN`. Van todas en ese
archivo: si no existe, crearlo, y si alguna hoy está exportada en la
shell, moverla ahí. Cualquier `docker compose ... up -d --force-recreate`
posterior (rotar una credencial, pasar al respaldo) lee ese archivo: con
una variable solo en la shell, una sesión SSH nueva recrearía los
servicios sin ella. Sin `CLOUDFLARE_TUNNEL_TOKEN`, por ejemplo,
`cloudflared` arranca con el token vacío y se corta el túnel. Y una
variable exportada le gana al `.env`.

Los broker URLs de `apps/backend/.env` usan `${REDIS_PASSWORD}`. Después
de mover las variables, confirmar que se siguen completando con la pass;
el comando cuenta las URLs sin pass y no muestra valores:
```sh
docker compose -f infra/docker/docker-compose.yml config -q \
  && docker compose -f infra/docker/docker-compose.yml config | grep -cE 'redis://:(@|\$+\{)'   # tiene que imprimir 0
```
Si `config -q` falla (por ejemplo, porque falta `REDIS_PASSWORD`), no se
imprime ningún número: frenar y completar `infra/docker/.env`.

`BACKEND_IMAGE_TAG` es el tag de la imagen de `api`, `worker` y `beat`;
sin setear, cae en `latest`. Durante el deploy, el SHA nuevo se exporta
en la shell y recién se escribe en `infra/docker/.env` cuando la
migración salió bien: si falla, el archivo sigue con el tag de la imagen
que está corriendo.

1. Push de imagen a registry privado (`deploy-backend.yml`).
2. SSH a la VPS. Todos los comandos van desde la raíz del repo y en la
   misma sesión.
3. Guardar la imagen que está corriendo, para el rollback, con un tag
   local `pre-deploy`:
   ```sh
   IMG=$(docker inspect --format '{{.Config.Image}}' ynara-api)
   echo "$IMG"   # imagen y tag actuales
   docker tag "$(docker inspect --format '{{.Image}}' ynara-api)" "${IMG%:*}:pre-deploy"
   ```
   El tag apunta al ID de la imagen que corre el contenedor, así que sirve
   aunque su tag sea `latest`, que `deploy-backend.yml` ya movió a la
   imagen nueva. Si el deploy anterior dejó corriendo una imagen rota,
   hacer el rollback antes de reintentar: si no, este paso guarda la
   imagen rota como `pre-deploy`.
4. Exportar el tag nuevo y bajar la imagen:
   ```sh
   export BACKEND_IMAGE_TAG=<sha-a-desplegar>
   docker compose -f infra/docker/docker-compose.yml pull api worker beat
   ```
   El `pull` baja la imagen pero no toca los contenedores que están
   corriendo.
5. **Migraciones**, a mano y con confirmación humana, antes de levantar la
   imagen nueva: ver "Aplicar migraciones antes de levantar la API" en
   [`RUNBOOK.md`](./RUNBOOK.md). Si falla, `unset BACKEND_IMAGE_TAG` y no
   seguir con el paso 6.
6. Fijar el tag y levantar la imagen nueva: editar la línea
   `BACKEND_IMAGE_TAG=<sha-a-desplegar>` de `infra/docker/.env` y después
   ```sh
   unset BACKEND_IMAGE_TAG
   docker compose -f infra/docker/docker-compose.yml up -d
   ```
7. Verificar health: `curl https://api.ynara.app/v1/health`.
8. Verificar los proveedores de IA: página System Health del panel admin
   (`GET /v1/admin/system`, bloque `ai`), con cada proveedor y los
   embeddings en `ok`. `/v1/health/ready` mira solo la DB y Redis.
9. Verificar logs: `docker compose -f infra/docker/docker-compose.yml logs -f api`.

Si `api`, `worker` o `beat` no arrancan por la config de IA, ver
"App no arranca por la config de IA" en [`RUNBOOK.md`](./RUNBOOK.md).

### Rollback
1. Volver a la imagen guardada en el paso 3 del deploy: editar
   `BACKEND_IMAGE_TAG=pre-deploy` en `infra/docker/.env` y después
   ```sh
   unset BACKEND_IMAGE_TAG   # si quedó exportada, le gana al .env
   docker compose -f infra/docker/docker-compose.yml up -d
   ```
   Sin `pull`: `pre-deploy` existe solo en la VPS y el `pull` fallaría.
   Si el paso 3 mostró un SHA, sirve también ese tag (con `pull`); si
   mostró `latest`, no, porque ya apunta a la imagen nueva. Con
   `pre-deploy` en `infra/docker/.env`, un `pull` sin el `export` del
   próximo deploy falla, porque ese tag no está en el registry.
2. Verificar (health, System Health y logs, como en el deploy).

El rollback de la imagen no deshace migraciones. Si el deploy aplicó una,
el código anterior corre contra el esquema nuevo: con migraciones
aditivas (columnas nullable, tablas o índices nuevos) eso funciona. Un
`alembic downgrade` en producción no es parte del rollback: ver el
RUNBOOK antes de considerarlo.

## Proveedores de IA

La IA se consume por API (ADR-028): en la VPS no hay GPU, pesos ni
servicios de modelos que levantar. La configuración vive en
`apps/backend/.env`, el `env_file` que comparten `api`, `worker` y `beat`.
Variables, fail-fast y salida a internet en
[`infra/prod/README.md`](../../infra/prod/README.md#proveedores-de-ia). En
corto:

- `LLM_BACKEND=api` y `LLM_PROVIDERS`: lista JSON en orden de prioridad (el
  primero es el principal y el resto, respaldo), con la credencial de cada
  proveedor en `LLM_API_KEY_<NAME>`.
- `EMBEDDING_BACKEND=api`, `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY` y
  `EMBEDDING_MODEL` (default `BAAI/bge-m3`, 1024 dimensiones). Los
  embeddings tienen un solo proveedor, sin respaldo.
- Con `ENVIRONMENT=production`, el backend no arranca si el LLM o los
  embeddings quedan en `fake`, si `LLM_PROVIDERS` está vacía o si falta una
  URL, un modelo o una credencial (ADR-028 D7). El error nombra la
  variable, nunca su valor.
- Voz ([ADR-029](../architecture/adrs/ADR-029-voz-por-api.md)):
  `VOICE_STT_BACKEND` y `VOICE_TTS_BACKEND` (`off`, `fake`, `openai` o
  `elevenlabs`, cada uno por su lado). **En production hay que setear los
  dos**: el default es `fake` y no arranca; `off` apaga la voz (el endpoint
  responde 503 y el cliente queda en solo texto). Con `openai`:
  `VOICE_OPENAI_API_KEY` (y, si hace falta, `VOICE_OPENAI_BASE_URL`,
  `VOICE_OPENAI_STT_MODEL`, `VOICE_OPENAI_TTS_MODEL`,
  `VOICE_OPENAI_TTS_VOICE`, `VOICE_OPENAI_TTS_INSTRUCTIONS`). Con
  `elevenlabs`: `VOICE_ELEVENLABS_API_KEY` y, para el TTS,
  `VOICE_ELEVENLABS_VOICE_ID` (más `VOICE_ELEVENLABS_BASE_URL`,
  `VOICE_ELEVENLABS_STT_MODEL`, `VOICE_ELEVENLABS_TTS_MODEL`). Compartidas:
  `VOICE_LANGUAGE` (`es`), `VOICE_MAX_AUDIO_BYTES` (2 MiB),
  `VOICE_MAX_SPEECH_CHARS` (2000, hasta 4096), `VOICE_TIMEOUT_S` (30), el
  plazo total por request `VOICE_REQUEST_DEADLINE_S` (60), el rate-limit
  `VOICE_{STT,TTS}_{MAX_REQUESTS,WINDOW_SECONDS}` y las cuotas diarias por
  usuario `VOICE_DAILY_AUDIO_SECONDS` (1800) y `VOICE_DAILY_SPEECH_CHARS`
  (20000). Las cuotas se reservan antes de llamar al proveedor (pedidos en
  paralelo no las pasan) y lo reservado se queda aunque la llamada falle.
  Acotan los caracteres pedidos al TTS y los segundos **estimados** del STT
  (por tamaño, a 16 kbit/s; con audio de bitrate bajo los reales pueden ser
  hasta ~2x lo estimado), no la factura del proveedor; y si Redis cae hacen
  fail-open. El tope de gasto real va además en el panel del proveedor. El
  backend sale a la API del proveedor de voz elegido, además de los de IA.
  `api`, `worker` y `beat` leen el mismo `apps/backend/.env`, así que los
  tres validan las `VOICE_*` al arrancar.

Las credenciales son secretos (regla #2): viven solo en el entorno de la
VPS, nunca en el repo, en `ynara.config.json` ni en el `environment:` del
compose. Un cambio en `apps/backend/.env` se aplica recreando los
contenedores: `docker compose -f infra/docker/docker-compose.yml up -d --force-recreate api worker beat`. Un
`docker compose restart` sigue con el entorno viejo.

**Datos reales.** Hasta cerrar las cinco compuertas de ADR-028 (legal,
crisis, costo, respaldo probado y latencia), los proveedores reciben solo
datos sintéticos (regla #4b).

El techo de concurrencia lo pone la cuota de los proveedores: los procesos
del worker se ajustan con `CELERY_CONCURRENCY`
([`infra/prod/README.md`](../../infra/prod/README.md#concurrencia-del-worker-de-celery)).
Rotar credenciales, pasar al respaldo a mano o atender una caída del
proveedor: [`RUNBOOK.md`](./RUNBOOK.md).

## Migración a V2

Cuando llegue el momento de mover de Supabase a Postgres self-hosted,
seguir `MIGRATION-SUPABASE-TO-SELFHOSTED.md`.

## Open questions

<!-- TODO -->
- Estrategia de blue/green vs rolling para backend.
- Window de mantenimiento estándar.
- Monitoring stack (Grafana + Loki vs Sentry-only).
