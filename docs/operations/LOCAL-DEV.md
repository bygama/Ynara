# LOCAL-DEV.md — Flujo de desarrollo diario

> Asume que ya hiciste el INSTALL.md una vez. Para el backend se requiere `uv >= 0.11.0`
> (fijado en `apps/backend/pyproject.toml` para compatibilidad con `uv.lock`).

## Levantar el stack

Opción rápida con Make:

```sh
make docker-dev-up   # Redis local
make dev-backend     # FastAPI :8080
make dev-web         # Next.js :3000
```

En 3 terminales separadas, o usando un multiplexer (tmux,
WezTerm, ConEmu).

## Flujo típico

1. Crear branch desde `main`:
   `git checkout -b feat/web-modo-bienestar`.
2. Editar código.
3. Lint + format:
   - JS/TS: `pnpm biome check --write`.
   - Python: `cd apps/backend && uv run ruff check . --fix && uv run ruff format .`.
4. Tests:
   - `pnpm turbo test`.
   - Backend: `cd apps/backend && uv run pytest`.
5. Commit (Conventional Commits en español):
   `git commit -m "feat(web): agregar layout base del modo bienestar"`.
6. PR contra `main` con el template.

## Trabajar con la DB

- Migraciones: ver `apps/backend/docs/MIGRATIONS.md`.
- Usuario de demo con datos sintéticos (eventos + recordatorios):
  `make seed ARGS="--credentials-file exports/demo-credenciales.txt"`.
  Para usarlas en reset y export, cargalas en el entorno del shell:
  `set -a; . exports/demo-credenciales.txt; set +a`.
  Para mostrar el producto, la cuenta de muestra (agenda de ~3 semanas,
  pendientes, recordatorios y memoria, fechas relativas a hoy):
  `make seed-muestra ARGS="--credentials-file exports/muestra-credenciales.txt"`
  (`ARGS="--dry-run"` solo imprime lo que mandaría).
- Reset de memoria local (DESTRUCTIVO, borra la del dueño del token):
  `make reset-memory` (con `ARGS="--dry-run"` solo muestra los
  conteos).
- Export de la cuenta a `exports/`: `make export-user-data` (con
  `ARGS="--memory-only"`, solo la memoria).
- Los tres hablan con la API (`make dev-backend` levantado). Reset y
  export necesitan `YNARA_TOKEN`, o `YNARA_EMAIL` + `YNARA_PASSWORD`,
  exportadas en el entorno. Detalle en
  [`scripts/README.md`](../../scripts/README.md).

## IA en desarrollo: fake por default

El backend arranca con `LLM_BACKEND=fake` y `EMBEDDING_BACKEND=fake`, los
valores que trae `apps/backend/.env.example`: sin credenciales, GPU,
servidor de modelos ni red. Así corren los tests y anda el resto del
backend (auth, sesiones, memoria, agenda), pero el chat no contesta:

- `FakeEmbeddingClient` da vectores deterministas (mismo texto, mismo
  vector), sin similitud semántica real.
- `FakeLlmClient` responde solo lo que un test le programa. En el servidor
  de dev no tiene nada programado, así que un turno de `/v1/chat` o
  `/v1/chat/stream` devuelve una respuesta degradada («IA pausada», sin
  guardar el turno) y el playground del panel admin responde 409. Para
  chatear hace falta un proveedor: ver
  [Probar contra un proveedor de IA](#probar-contra-un-proveedor-de-ia).

El reranker es siempre un passthrough (ADR-028 D5).

La voz ([ADR-029](../architecture/adrs/ADR-029-voz-por-api.md)) también
arranca en `fake` (`VOICE_STT_BACKEND` y `VOICE_TTS_BACKEND`): la
transcripción devuelve siempre la misma frase y la síntesis unos bytes fijos
que no son voz. Para probar con un proveedor, cada sentido por su lado:
`openai` (con `VOICE_OPENAI_API_KEY`) o `elevenlabs` (con
`VOICE_ELEVENLABS_API_KEY` y, para la síntesis, `VOICE_ELEVENLABS_VOICE_ID`);
`off` apaga ese sentido. Rigen las mismas reglas de datos que para la IA:
solo audio sintético hasta cerrar las compuertas de ADR-028. Las cuotas
diarias (`VOICE_DAILY_AUDIO_SECONDS`, `VOICE_DAILY_SPEECH_CHARS`) también
corren en local (reservan antes de llamar, también al proveedor `fake`): si
probando se llega al tope, el endpoint responde 429
`voice_quota_exceeded` hasta la medianoche; para seguir, subirlas en el
`.env` o borrar las keys `voice:quota:*` del Redis local.

## Probar contra un proveedor de IA

Es opcional. La IA se consume por API de proveedores compatibles con
OpenAI o con la Messages API de Anthropic
([ADR-028](../architecture/adrs/ADR-028-inferencia-por-api.md),
[ADR-031](../architecture/adrs/ADR-031-cliente-nativo-messages-api.md)):
no se levanta ningún modelo en tu máquina. **Hasta cerrar las compuertas
de ADR-028, al proveedor van solo datos sintéticos** (regla #4b): nada de
datos personales reales, tampoco los tuyos.

En `apps/backend/.env`, editando las líneas que ya trae `.env.example` (no
agregues una segunda línea de la misma variable):

```sh
# Chat, agente y consolidación.
LLM_BACKEND=api
# Una sola línea, en orden de prioridad: el primero es el principal y el resto,
# respaldo. Para probar alcanza con uno, y su models cubre los dos alias.
LLM_PROVIDERS=[{"name":"principal","base_url":"https://api.example.com/v1","models":{"conversacional":"proveedor/modelo-chat","agente":"proveedor/modelo-agente"},"supports_reasoning_effort":false}]
# La credencial de cada proveedor: LLM_API_KEY_ más su name en mayúsculas.
LLM_API_KEY_PRINCIPAL=

# Embeddings (opcional: si quedan en fake, la memoria usa vectores del fake).
EMBEDDING_BACKEND=api
EMBEDDING_BASE_URL=https://api.example.com/v1
EMBEDDING_API_KEY=
EMBEDDING_MODEL=BAAI/bge-m3
```

- Los valores son de ejemplo: la URL base va por https e incluye el `/v1`, y
  los ids de modelo son los del proveedor. Los alias `conversacional` y
  `agente` son obligatorios; un modo puede tener además su propio modelo
  ([ADR-044](../architecture/adrs/ADR-044-un-modelo-por-modo.md)).
- `.env.example` trae dos proveedores de ejemplo, `principal` y `respaldo`:
  si dejás los dos, cada uno necesita su credencial. Con uno solo, la
  `LLM_API_KEY_RESPALDO` que sobra no molesta.
- Con `LLM_BACKEND=api` el backend no arranca si `LLM_PROVIDERS` está vacía
  o si falta la credencial de un proveedor; con `EMBEDDING_BACKEND=api`, si
  falta la URL, la credencial o el modelo. El error nombra la variable.
- Las credenciales son secretas (regla #2): solo en tu `.env`, nunca en el
  repo, en `ynara.config.json` ni en un log.
- Pasar los embeddings de `fake` a `api` sobre una DB que ya tiene memoria
  guardada mezcla vectores del fake con los del proveedor, y la búsqueda
  por similitud no encuentra los viejos. Probá con una DB de dev limpia
  (re-embeddear es una migración de datos, ADR-028 D4).
- Un `.env` de antes de ADR-028 con `LLM_BACKEND=vllm` o
  `EMBEDDING_BACKEND=vllm` no arranca: esos valores ya no son válidos.
  `LLM_SERVING` y las `RERANKER_*` que hayan quedado se ignoran.
- Para probar un modelo sin pasar por un modo, el playground del panel
  admin (`/sistema/probar`) llama al proveedor sin sesión ni memoria; con
  `LLM_BACKEND=fake` responde 409.

### Prueba de humo del cliente de Anthropic

`apps/backend/scripts/check_anthropic.py` verifica contra la API real lo que
los tests con `MockTransport` no pueden: que la Messages API acepta los
requests tal como los arma `AnthropicClient` (razonamiento adaptativo con
`block_binding`, `between_tools`, `disabled`, la vuelta con tools, la
confirmación forzada, streaming y caché). Manda solo mensajes sintéticos
fijos del script y **gasta tokens**: corrélo a mano, nunca en la CI.

No usa `LLM_PROVIDERS` ni `Settings`, así que no hace falta tocar la cadena
de proveedores del backend. Solo lee `LLM_API_KEY_CLAUDE` (o
`LLM_API_KEY_<NOMBRE>` con `--nombre`), del entorno o del `.env` de la
carpeta donde lo corrés. La base URL tiene que ser https y
`api.anthropic.com`, porque la credencial viaja a ese host: otra solo pasa
con `--otro-host`, y entonces la credencial va al host que pongas, así que
usalo solo con uno en el que confíes. Desde `apps/backend`:

```powershell
# Lista los casos; no manda nada.
.venv\Scripts\python.exe scripts\check_anthropic.py --modelo <id-del-modelo>
# Manda todos los casos (o uno, con --caso <nombre>).
.venv\Scripts\python.exe scripts\check_anthropic.py --modelo <id-del-modelo> --enviar
```

- Antes de los casos consulta `GET /models`, que no gasta tokens: si la
  credencial o la versión fallan, no manda nada más.
- Cada caso termina en `OK`, `FALLA` o `NO CONCLUYE`, cuando el modelo no
  hizo lo que el caso necesitaba: por ejemplo, contestar sin llamar a la
  tool, o llamarla sin razonamiento firmado, que deja la vuelta sin bloques
  que reenviar. Sale con código 1 si alguno falla. Los casos con tools
  piden esfuerzo alto y una cuenta antes de la tool, para que el modelo
  razone.
- `--apagado` elige cómo se apaga el razonamiento en todos los casos:
  `disabled` (el default) o `between_tools`. Hay modelos que rechazan
  `disabled` con un 400 que dice cuál aceptan: en ese caso, repetí con
  `--apagado between_tools` y usá ese mismo modo en el `off` de
  `LLM_PROVIDERS`. Si el modelo no acepta ninguno de los dos, no se puede
  apagar: su `off` va en `adaptive` con el esfuerzo mínimo (ADR-031).
- Imprime el resultado de cada caso con su detalle (el `finish_reason` o la
  cantidad de llamadas), los tokens y los tipos de bloque cuando los hay, y
  de cada request que falló, el status, el tipo y el mensaje del error y el
  `request-id`. Nunca la credencial, el texto del modelo, el razonamiento ni
  las firmas.
- `cambio_de_esfuerzo` dice si la API acepta, en la confirmación, un
  esfuerzo en `off` distinto del de `on`. Con `disabled` el validador
  exige el mismo; con `between_tools` no, porque un modelo lo aceptó
  (ADR-031 D3). Si con tu modelo la API lo rechaza, poné en `off` el
  esfuerzo de `on`: el validador no te va a frenar. Antes corre la misma
  confirmación con el mismo esfuerzo como control; si el control no pasa,
  no concluye. Solo un 400 de request inválido en la confirmación cuenta
  como rechazo (un contexto excedido, no); cualquier otro error es una
  falla.

## Hot reload

- Web: Next.js auto-reload.
- Mobile: Expo auto-reload.
- Backend: `--reload` en uvicorn.
- Workers Celery: requieren restart manual al cambiar código de
  tasks. `make dev-backend` por ahora no levanta el worker; ver
  `apps/backend/AGENTS.md` para correrlo aparte.

## Trucos

- `pnpm turbo run dev --filter web --filter backend` levanta solo
  esos dos.
- `pnpm biome check --write` antes de commitear suele evitar
  reverts.
- Para debuggear queries SQL de SQLAlchemy: setear
  `SQLALCHEMY_ECHO=1` en `.env`.

## Convención de archivos chicos

- TS strict: target menos de 300 líneas por archivo, refactor si
  pasa de 500.
- Python: idem.
- Si necesitás romper la regla, justificalo en PR.
