# scripts/

Shells de utilidad. Ejecutables manuales — no se corren desde CI sin
revisión.

## Scripts

- `init.sh` — bootstrap inicial del proyecto (crea `.env` desde
  example, valida dependencias del sistema).
- `seed-db.sh` — crea un usuario **sintético**
  (`demo+<timestamp>@example.com`, contraseña generada al azar que
  cumple la política de registro) y le carga datos de prueba por la API:
  onboarding, 3 eventos, 2 recordatorios y 3 pendientes (`POST /v1/tasks`:
  uno importante con horario, uno con modo y uno suelto). Con
  `--with-memory` el onboarding siembra también memoria. La contraseña no
  se imprime salvo `--show-password`, o se guarda con
  `--credentials-file`. Solo corre contra localhost salvo
  `--allow-remote`. Con `--sample` (`make seed-muestra`) carga en cambio la
  **cuenta de muestra** para mostrar el producto: la persona de la demo
  (Mateo, diseñador en una agencia que cursa de noche y escribe la tesis)
  con 22 eventos en hora de Buenos Aires (8 series semanales de 3 semanas,
  con la semana tipo, y puntuales de la semana pasada y las próximas dos,
  uno de día completo), 10 pendientes (2 hechos, 1 vencido), 8
  recordatorios (1 hecho, 1 vencido) y memoria vía el onboarding; las
  fechas son relativas a hoy. Todo por la API: no hay charlas ni memoria
  episódica, porque no se crean sin inferencia. `--dry-run` imprime los
  requests sin llamar a la API.
- `reset-memory.sh` — **DESTRUCTIVO**. Borra toda la memoria del
  usuario dueño del token con el flujo real de `POST /v1/memory/wipe`:
  preview con los conteos, confirmación escribiendo `borrar` y execute
  con los `expected_*` del preview (si la memoria cambió en el medio, la
  API da 409 y no borra nada). `--dry-run` solo muestra los conteos;
  `--yes` saltea la pregunta (sin TTY y sin `--yes`, corta). Se niega a
  correr en CI, con `ENVIRONMENT=production` o contra una URL que no sea
  localhost (salvo `--allow-remote`). Contra una API remota no acepta
  `--yes`: hay que escribir `borrar <host>` en una terminal.
- `export-user-data.sh` — exporta, descifrada, la cuenta del usuario
  dueño del token vía `GET /v1/users/me/export` a
  `exports/account-<user_id>-<fecha>.json`, o solo la memoria vía
  `GET /v1/memory/export` con `--memory-only`
  (`exports/memory-<user_id>-<fecha>.json`). También `-o ARCHIVO`.
  `exports/` está en `.gitignore`; el archivo nace con permisos 0600
  donde el sistema de archivos lo soporta (en Windows hereda los de la
  carpeta). Los dos exports comparten el rate-limit por usuario.
- `ynara-doctor.sh` — validaciones pre-PR (doctor 10/10); corre antes
  de abrir cualquier PR.
- `lib/ynara-api.sh` — helpers compartidos de los tres scripts de API
  (URL, login, requests con curl, lectura de campos planos del JSON). Se
  carga con `source`.

## Configuración de los scripts de API

Todo por variables de entorno, nunca por argumento (así no queda en el
historial del shell ni en la lista de procesos):

| Variable | Para qué |
| --- | --- |
| `YNARA_API_URL` | URL base de la API, sin `?` ni `#`. Default `http://localhost:8080` (`make dev-backend`). Si no es local, tiene que ser `https://`. |
| `YNARA_TOKEN` | Access token (Bearer) del usuario. Tiene prioridad sobre el login. |
| `YNARA_EMAIL` + `YNARA_PASSWORD` | Alternativa a `YNARA_TOKEN`: el script hace login con `POST /v1/auth/token`. |

`seed-db.sh` no usa token: crea su propio usuario. Con
`--credentials-file ARCHIVO` deja email y contraseña en formato
`VAR=valor`; para usarlas en reset y export:
`set -a; . ./ARCHIVO; set +a` (si `YNARA_TOKEN` está definido, tiene
prioridad y se ignoran). Ninguno lee `.env`.

Requisitos: `bash` y `curl` (sin `jq`). Cada script tiene `--help`.
Desde el Makefile: `make seed`, `make reset-memory`,
`make export-user-data`, con flags en `ARGS="..."`.

## Convención

- Bash con `set -euo pipefail`.
- Cualquier acción destructiva pide confirmación interactiva. Saltearla
  exige un flag explícito (`--yes`), que contra una API remota no vale.
- Si es para producción, requiere confirmación humana doble (regla
  #1).
- Nunca se imprime el body de una respuesta ni contenido del usuario:
  los mensajes llevan solo status HTTP, ids opacos y conteos (regla #4).
