# DEPLOY.md — Deploy de Ynara

## Topología

Ver `docs/architecture/diagrams/deploy-topology.md`.

Producción corre en el VPS de Hostinger con Coolify
([ADR-033](../architecture/adrs/ADR-033-vps-con-coolify-y-postgres-propio.md)); el
procedimiento está en [Coolify](#coolify). Las secciones [Web (Vercel)](#web-vercel) y
[Backend (VPS)](#backend-vps) describen el esquema anterior, con Vercel y Cloudflare
Tunnel, que no está en uso.

- **Web** → Coolify en el VPS, `https://yanarapp.mateogs.tech` (Next.js 16).
- **Admin** → Coolify en el VPS, `https://ynara-admin.mateogs.tech` (Next.js 16, panel
  interno de ADR-017: solo agregados, nunca contenido de usuario).
- **Landing** → Coolify en el VPS, `https://ynara.mateogs.tech` (Next.js 16), con el deck
  de la tesis en `/presentacion`.
- **Mobile** → Expo EAS Build (iOS + Android).
- **Backend** → Coolify en el VPS, sin GPU, detrás de Traefik:
  `https://ynara-api.mateogs.tech`.
- **DB** → Postgres 16 con pgvector, en el compose del backend.
- **Cache / queue / auth store** → Redis, en el compose del backend.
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
- `.github/workflows/ci-e2e.yml` — **E2E CI**: los specs de Playwright de
  `tests/e2e/` en Chromium, contra el dev de `apps/web` con MSW. Corre en los PRs
  y en cada push a `main` con cambios en `apps/web/**`, packages, `tests/e2e/**`,
  el `package.json` raíz, el lockfile, `pnpm-workspace.yaml` o el workflow; sube
  el reporte HTML con los traces como artifact (también si un spec pasó en el retry).
- `.github/workflows/ci-web.yml` — **Web CI** scopeada a `apps/web/**` +
  packages compartidos: biome + tsc (typecheck) + vitest + `next build`.
  `apps/mobile` queda **fuera de CI** por ahora (su typecheck falla: los tipos
  de NativeWind no exponen `className`).
- `.github/workflows/contract.yml` — **Contract CI** en todo PR y push a
  `main`, sin filtro de paths: sin `@supabase/supabase-js` en el frontend
  (regla #5) y Conventional Commits con scope (reglas #6/#8).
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
   Si el cambio toca worker y API, van en ese orden: ver [`RUNBOOK.md`](./RUNBOOK.md#orden-de-publicación).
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

## Coolify

Producción: el VPS de Hostinger con Coolify, en el proyecto **Ynara** del panel. El
acceso lo da Mateo. El VPS es compartido con otros proyectos, así que no se tocan
sus recursos, no se reinicia Coolify y no se publican puertos en el host
([ADR-033](../architecture/adrs/ADR-033-vps-con-coolify-y-postgres-propio.md)).

### Recursos

**Backend.** Recurso de tipo Docker Compose:

| Campo | Valor |
|---|---|
| Repositorio | `https://github.com/bygama/Ynara` (la rama va en la URL: `/tree/<rama>`) |
| Base directory | `/infra/coolify` |
| Docker compose location | `/docker-compose.yml` |
| Dominio | `https://ynara-api.mateogs.tech`, en el servicio `api` y el puerto 8080 |

**Web.** Recurso de tipo Dockerfile:

| Campo | Valor |
|---|---|
| Repositorio | El mismo, con la base `/` |
| Dockerfile | `infra/docker/Dockerfile.web` |
| Dominio | `https://yanarapp.mateogs.tech`, en el puerto 3000 |

**Admin.** Recurso de tipo Dockerfile, igual que la web:

| Campo | Valor |
|---|---|
| Repositorio | El mismo, con la base `/` |
| Dockerfile | `infra/docker/Dockerfile.admin` |
| Dominio | `https://ynara-admin.mateogs.tech`, en el puerto 3000 |
| Build variable | `NEXT_PUBLIC_API_URL=https://ynara-api.mateogs.tech` (se inlinea al compilar) |

Para que el panel funcione, en el backend:

- `CORS_ORIGINS` suma el origen del admin, separado por coma:
  `https://yanarapp.mateogs.tech,https://ynara-admin.mateogs.tech`.
- `ADMIN_BOOTSTRAP_IDS` lleva el id de la cuenta que entra al panel (o varios, por
  coma). Ese id sale de la app con la sesión abierta, en la consola del navegador:
  `JSON.parse(localStorage.getItem("ynara.user")).state.userId`.
- Opcional: `ADMIN_ALLOWED_IPS` con las IP o rangos desde los que se entra; vacía, se
  entra desde cualquier IP con una cuenta admin.

El login del panel es con mail y contraseña, y con «Entrar con Google» si el build lleva
`NEXT_PUBLIC_GOOGLE_CLIENT_ID` (abajo). Cualquier rechazo del panel responde el mismo 401,
sin decir el motivo.

- `NEXT_PUBLIC_GOOGLE_CLIENT_ID` (variable de build, *Build time* prendido y *Standard
  build arguments*, como `NEXT_PUBLIC_API_URL`): el mismo client id que la web y que
  `GOOGLE_CLIENT_ID` del backend. Es público. Sin ella no aparece el botón y el login queda
  con mail y contraseña. Next la inlinea al compilar: cambiarla obliga a redeployar.
- En Google Cloud, el cliente OAuth tiene que sumar `https://ynara-admin.mateogs.tech` a
  los *Orígenes autorizados de JavaScript*.
- «Entrar con Google» usa el mismo `POST /v1/auth/google` que la web: ahí un mail
  desconocido crea una cuenta común de Ynara. No da acceso al panel (el gate sigue siendo
  `ADMIN_BOOTSTRAP_IDS` / `is_admin`), pero deja la cuenta creada.

**Landing.** Recurso de tipo Dockerfile, igual que la web. El deck de la tesis es la ruta
`/presentacion` de la misma app:

| Campo | Valor |
|---|---|
| Repositorio | El mismo, con la base `/` |
| Dockerfile | `infra/docker/Dockerfile.landing` |
| Dominio | `https://ynara.mateogs.tech`, en el puerto 3000 |

No lleva variables ni consume el backend, así que se redeploya sola, en cualquier orden.

Los cuatro recursos se despliegan desde la rama `main`. El backend va antes que la web:
la web nueva le pide al backend campos que uno viejo no conoce.

Al cargar un dominio, Coolify suma solo la variante `www.`. Esa variante no resuelve y
rompe el certificado: hay que borrarla dejando sin tildar "delete DNS record". Un recurso
nuevo trae además una URL de prueba en `sslip.io`, que también se borra.

### Variables

Las del backend van en *Environment Variables* del recurso. Coolify inyecta solo las
que el compose nombra con `${VAR}`.

- **Las genera Coolify al primer deploy:**
  - `SERVICE_HEX_64_POSTGRES` y `SERVICE_HEX_64_REDIS`: las pass de la base y de Redis.
  - `SERVICE_HEX_64_JWT`: el `JWT_SECRET`.
  - `SERVICE_REALBASE64_MEMORYKEY`: la master key de la memoria. Hay que copiarla al
    gestor de secretos: si se pierde, la memoria cifrada no se lee más.

  Ninguna se cambia después. La pass de Postgres en particular queda fijada en el
  volumen.
- **Las carga una persona en el panel:**
  - `LLM_PROVIDERS`, con los `name` `principal` y `respaldo`.
  - `LLM_API_KEY_PRINCIPAL` y `LLM_API_KEY_RESPALDO`.
  - `EMBEDDING_BASE_URL` y `EMBEDDING_API_KEY`.
  - `CORS_ORIGINS`, con el origen de la web.
  - Las de voz, si se prende: con ElevenLabs, `VOICE_STT_BACKEND` y
    `VOICE_TTS_BACKEND` en `elevenlabs`, `VOICE_ELEVENLABS_API_KEY` y
    `VOICE_ELEVENLABS_VOICE_ID`. Los modelos tienen default en el compose (`scribe_v2`
    y `eleven_flash_v2_5`); las otras `VOICE_*` no llegan al contenedor.
  - `GOOGLE_CLIENT_ID`, para el ingreso con Google. Vacía, la ruta responde 404.
  - `GOOGLE_CLIENT_SECRET`, el secreto del mismo cliente OAuth, para conectar Google
    Calendar (ADR-041). Vacía, la app no ofrece la conexión.
  - Las del mail de recuperación de la contraseña: `MAIL_SMTP_USER`,
    `MAIL_SMTP_PASSWORD` (la contraseña de aplicación de la cuenta de Gmail) y
    `MAIL_FROM` (solo la dirección, sin nombre). `MAIL_BACKEND` queda en `off`
    hasta que el worker con la task esté deployado; recién ahí se pasa a `smtp`.
    Con `off`, pedir el código responde 503.
  - Las de los avisos por Web Push (ADR-042): `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`
    (un secreto) y `VAPID_SUBJECT` (`https://yanarapp.mateogs.tech`, o `mailto:` con un
    mail del equipo). Las tres juntas
    o ninguna; vacías, la web dice que los avisos no están disponibles. El par se
    genera una sola vez, en la máquina del dueño, desde `apps/backend`:

    ```sh
    uv run python -c "import base64; from cryptography.hazmat.primitives import serialization as s; from cryptography.hazmat.primitives.asymmetric import ec; k = ec.generate_private_key(ec.SECP256R1()); b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode(); print('VAPID_PUBLIC_KEY=' + b(k.public_key().public_bytes(s.Encoding.X962, s.PublicFormat.UncompressedPoint))); print('VAPID_PRIVATE_KEY=' + b(k.private_numbers().private_value.to_bytes(32, 'big')))"
    ```

    Cambiar el par invalida todas las suscripciones: cada navegador tiene que volver a
    prender los avisos en «Vos».
  - Las del cobro con Mercado Pago (ADR-043), solo cuando se prenda: `BILLING_ENABLED`
    en `true`, `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` (secretos, de la aplicación de
    Mercado Pago del vendedor) y `WEB_APP_URL` (el origen https de la web, sin barra
    final: la vuelta del checkout es `{WEB_APP_URL}/tu?plan=vuelta`). En production,
    `BILLING_ENABLED=true` sin alguna de las tres no arranca. Apagado (default) no hace
    falta ninguna y los topes de Premium igual valen para las cuentas a las que el admin
    les dé Premium. Antes de prenderlo, ver lo que falta en ADR-043 (credenciales,
    cuentas de prueba, la URL pública del webhook, `/privacidad` y el botón de
    arrepentimiento). El webhook se configura en el panel de Mercado Pago con
    `https://ynara-api.mateogs.tech/v1/billing/webhooks/mercadopago`; si no llega, la
    reconciliación diaria del `beat` y el `/sync` de la vuelta del checkout aplican igual
    los cobros.
    `BILLING_ENABLED` decide solo las altas: con `MP_ACCESS_TOKEN` cargado, la baja, el
    `/sync`, el webhook, la reconciliación y la baja al borrar una cuenta siguen andando
    aunque el cobro esté apagado. **No saques las credenciales mientras haya
    suscripciones vivas**: sin ellas nadie puede darse de baja y borrar una cuenta con una
    suscripción viva da 503. En production, `MP_API_BASE_URL` (default
    `https://api.mercadopago.com`) no se puede cambiar, y `WEB_APP_URL` no puede ser
    `localhost` ni una IP local.

  El resto tiene default en el compose.

  Las variables se leen al arrancar: después de cambiar una en el panel hay que hacer
  *Redeploy* para que `api`, `worker` y `beat` la tomen. Los valores de los backends van
  en minúscula (`smtp`, `elevenlabs`), y para volver al default se borra la variable en
  vez de dejarla vacía.

  En el backend, *Build secrets* va en **Docker BuildKit secrets**. Con *Standard build arguments*,
  Coolify pasa todas las variables como build args, y los secretos quedan en la metadata
  de la imagen.

La web lleva tres variables, las tres con *Build time* prendido y *Build secrets* en
*Standard build arguments*, porque el Dockerfile las lee como `ARG`:

- `NEXT_PUBLIC_API_URL=https://ynara-api.mateogs.tech`.
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, el mismo client id que `GOOGLE_CLIENT_ID` del
  backend. Es público. Sin ella no aparece el botón de Google. El cliente OAuth de
  Google tiene que listar el origen de la web en *Authorized JavaScript origins*.
- `NEXT_PUBLIC_NEW_DESIGN`, variable de build: el valor tiene que ser `true`, o
  `false` / vacío: cualquier otro valor rompe el build. `true` prende el diseño nuevo;
  `false` o vacía y redeployar vuelve al diseño anterior. Con suscripciones vivas no se
  apaga: la baja de Premium está solo en el diseño nuevo.

Next las inlinea al compilar, así que cambiarlas obliga a redeployar.

### Deploy

1. Cambio en el compose: *Reload Compose*, *Save* y recién ahí *Redeploy*. Coolify
   despliega el compose guardado en el panel, no el del repo.
2. *Redeploy* (o *Deploy* la primera vez). Seguir el log hasta "New container
   started". Coolify compila la imagen y reemplaza los contenedores.
3. **Migraciones**, a mano y con confirmación humana. Van en la terminal del contenedor
   `api` (*Terminal* del recurso). La terminal junta el texto multilínea en una sola
   línea, así que los comandos van de a uno, con Enter después de cada uno:
   ```sh
   sh -c 'test -z "$TEST_DATABASE_URL" && echo "sin TEST_DATABASE_URL" || echo "TEST_DATABASE_URL definida: frenar"'
   uv run alembic current
   uv run alembic heads
   uv run alembic upgrade head
   uv run alembic current
   ```
   El último tiene que mostrar la revisión de `heads` con `(head)`.

   Coolify levanta el código nuevo antes de migrar: entre el paso 2 y este, el código
   nuevo corre contra el esquema viejo. Con migraciones aditivas, la ventana dura lo
   que tarda el `upgrade`. Con una que no lo sea, ver el RUNBOOK antes de deployar.

   Antes de migrar una base con datos va un `pg_dump`. Todavía no hay backups
   programados.
   Si también cambia la web, publicarla al final: ver [`RUNBOOK.md`](./RUNBOOK.md#orden-de-publicación).
4. Verificar:
   ```sh
   curl https://ynara-api.mateogs.tech/v1/health
   curl https://ynara-api.mateogs.tech/v1/health/ready
   ```
   El primero tiene que dar `ok`, y el segundo, `database` y `redis` en `ok`. En
   *Logs*, `api` tiene que decir "Application startup complete", `worker` "ready" y
   `beat` "Starting...". Los proveedores de IA se ven en System Health del panel
   admin.

### Rollback

Revertir el commit en la rama que despliega Coolify y redeployar. Igual que en el
esquema anterior, volver el código atrás no deshace migraciones.

Si se vuelve la web a una versión anterior a la que guarda las charlas en `ynara.chats`,
arranca sin las charlas de antes. Al publicar de nuevo reaparecen, y las creadas durante el
rollback se pierden.

## Proveedores de IA

La IA se consume por API (ADR-028): en la VPS no hay GPU, pesos ni
servicios de modelos que levantar. La configuración vive en
`apps/backend/.env`, el `env_file` que comparten `api`, `worker` y `beat`.
Variables, fail-fast y salida a internet en
[`infra/prod/README.md`](../../infra/prod/README.md#proveedores-de-ia). En
corto:

- `LLM_BACKEND=api` y `LLM_PROVIDERS`: lista JSON en orden de prioridad (el
  primero es el principal y el resto, respaldo), con la credencial de cada
  proveedor en `LLM_API_KEY_<NAME>`. Para darle a un modo su propio modelo, o
  sacárselo, ver
  [ADR-044](../architecture/adrs/ADR-044-un-modelo-por-modo.md).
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

Ya hecha: producción arrancó con Postgres propio en el VPS
([ADR-033](../architecture/adrs/ADR-033-vps-con-coolify-y-postgres-propio.md)).
`MIGRATION-SUPABASE-TO-SELFHOSTED.md` queda para una base que venga de Supabase.

## Open questions

<!-- TODO -->
- Estrategia de blue/green vs rolling para backend.
- Window de mantenimiento estándar.
- Monitoring stack (Grafana + Loki vs Sentry-only).
