#!/usr/bin/env bash
# Siembra un usuario SINTÉTICO con datos de prueba, todo por la API (no
# toca la DB directo): registro, onboarding, eventos y recordatorios.
# Pensado para preparar una demo o probar la app en local.
#
# Ver --help para el uso.

set -euo pipefail

# shellcheck source=lib/ynara-api.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/ynara-api.sh"

usage() {
  cat <<'EOF'
Uso: bash scripts/seed-db.sh [--with-memory] [--show-password]
                             [--credentials-file ARCHIVO] [--allow-remote]
                             [-h|--help]

Crea un usuario sintético (demo+<timestamp>@example.com) con una contraseña
generada al azar que cumple la política de registro, y le carga datos de
prueba por la API:

  - POST /v1/auth/register + POST /v1/auth/token
  - POST /v1/onboarding   (preferencias operativas; deja el onboarding hecho)
  - POST /v1/events       (3 eventos en los próximos días)
  - POST /v1/reminders    (2 recordatorios)
  - POST /v1/tasks        (3 pendientes: con horario, sin horario y uno importante)

Memoria no hay endpoint para crearla directo; con --with-memory el
onboarding manda también ánimo + "sobre vos" sintéticos y el backend los
siembra en memoria.

Opciones:
  --with-memory             Sembrar memoria vía el onboarding. Usa el
                            embedder que tenga configurado el backend
                            (EMBEDDING_BACKEND=fake en local por default).
  --show-password           Imprimir la contraseña generada.
  --credentials-file ARCH   Guardar email + contraseña en ARCH (corta si ya
                            existe), en formato VAR=valor: se carga con
                            set -a; . ./ARCH; set +a. Permisos 0600 donde
                            el sistema de archivos lo soporta (en Windows
                            hereda los de la carpeta). Sugerido: exports/,
                            que está en .gitignore.
  --allow-remote            Permitir una YNARA_API_URL que no sea localhost
                            (tiene que ser https://).
  -h, --help                Mostrar esta ayuda.

Sin --show-password ni --credentials-file la contraseña no se muestra ni se
guarda: el usuario queda creado pero no vas a poder loguearte con él.

No usa token: crea su propio usuario.

Entorno:
  YNARA_API_URL       URL base de la API (default http://localhost:8080).
  YNARA_INVITE_CODE   Código de invitación para el registro, si el backend
                      corre con AUTH_INVITE_REQUIRED prendido (apagado por default).

Si falla a la mitad (onboarding, un evento, un recordatorio o un pendiente), el usuario
queda creado con lo que llegó a cargarse; volver a correrlo crea otro
usuario, no completa el anterior.

Rate-limits: el registro tiene freno por IP y eventos/recordatorios/pendientes
por usuario; si salta un 429, esperá el Retry-After y volvé a correr.
EOF
}

with_memory=0
show_password=0
credentials_file=""
allow_remote=0
while [ $# -gt 0 ]; do
  case "$1" in
    --with-memory)
      with_memory=1
      shift
      ;;
    --show-password)
      show_password=1
      shift
      ;;
    --credentials-file)
      [ $# -ge 2 ] || ynara_die "$1 necesita un archivo"
      credentials_file="$2"
      shift 2
      ;;
    --allow-remote)
      allow_remote=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'opción desconocida: %s\n\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

ynara_init seed
ynara_require_local "$allow_remote"

if [ -n "$credentials_file" ] && [ -e "$credentials_file" ]; then
  ynara_die "el archivo de credenciales ya existe; elegí otro"
fi

# Contraseña al azar: 20 alfanuméricos + al menos una letra y un dígito
# (política de app/schemas/auth.py: 10-128 chars, letra + número, no común,
# sin el email adentro). `head -c` sobre el archivo evita el SIGPIPE que
# rompería pipefail con `tr </dev/urandom | head`.
generate_password() {
  local random
  random="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-20)"
  [ "${#random}" -ge 16 ] || ynara_die "no se pudo generar una contraseña al azar"
  printf 'Yn%s7' "$random"
}

now="$(date +%s)"
email="demo+$(date -u +%Y%m%d%H%M%S)$((RANDOM % 1000))@example.com"
password="$(generate_password)"

# 1. Registro.
body="$YNARA_TMP_DIR/register.json"
password_json="$(ynara_json_escape "$password")"
if [ -n "${YNARA_INVITE_CODE:-}" ]; then
  invite_json="$(ynara_json_escape "$YNARA_INVITE_CODE")"
  printf '{"email":"%s","password":"%s","display_name":"Demo","invite_code":"%s"}' \
    "$email" "$password_json" "$invite_json" >"$body"
else
  printf '{"email":"%s","password":"%s","display_name":"Demo"}' "$email" "$password_json" >"$body"
fi
ynara_request POST /v1/auth/register "$body"
rm -f "$body"
case "$YNARA_HTTP_STATUS" in
  201) ;;
  403) ynara_die "registro: 403, el backend exige un código de invitación válido (YNARA_INVITE_CODE)" ;;
  409) ynara_die "registro: 409, el email sintético ya existe; volvé a correr el script" ;;
  422) ynara_die "registro: 422, la API rechazó el email o la contraseña generada (¿cambió la política?)" ;;
  *) ynara_fail_status "registrar el usuario" ;;
esac
user_id="$(ynara_json_str "$(ynara_response_file)" id)"
[ -n "$user_id" ] || ynara_die "registro: la respuesta no trae id"
ynara_require_uuid "$user_id" "registro"
ynara_log "usuario sintético creado: $user_id ($email)"

if [ -n "$credentials_file" ]; then
  mkdir -p "$(dirname "$credentials_file")"
  printf 'YNARA_EMAIL=%s\nYNARA_PASSWORD=%s\n' "$email" "$password" >"$credentials_file"
  chmod 600 "$credentials_file" 2>/dev/null || true
  ynara_log "credenciales guardadas en $credentials_file (texto plano; no lo compartas)"
fi

# 2. Login.
ynara_login "$email" "$password"

# 3. Onboarding (operativo siempre; ánimo + "sobre vos" solo con --with-memory).
body="$YNARA_TMP_DIR/onboarding.json"
if [ "$with_memory" = "1" ]; then
  cat >"$body" <<'EOF'
{"display_name":"Demo","interested_modes":["productividad","estudio"],"a11y":{"text_size":"md","high_contrast":false,"motion":"auto"},"mood":["con energía"],"about":{"dedication":"ambos","study_what":"Programación (dato de prueba)","work_what":"Soporte técnico (dato de prueba)","purpose":"Ordenar la semana (dato de prueba)","interests":"Ajedrez y running (dato de prueba)"}}
EOF
else
  cat >"$body" <<'EOF'
{"display_name":"Demo","interested_modes":["productividad","estudio"],"a11y":{"text_size":"md","high_contrast":false,"motion":"auto"}}
EOF
fi
ynara_request POST /v1/onboarding "$body"
[ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "completar el onboarding"
if [ "$with_memory" = "1" ]; then
  ynara_log "onboarding completo (con siembra de memoria)"
else
  ynara_log "onboarding completo (sin memoria; usá --with-memory para sembrarla)"
fi

# Epoch del día D a la hora H (UTC), contando desde hoy.
at_day_hour() {
  local day_start=$((now - now % 86400))
  printf '%s' $((day_start + $1 * 86400 + $2 * 3600))
}

# 4. Eventos.
events=0
create_event() {
  local title="$1" start="$2" duration="$3" mode="$4"
  local event_body="$YNARA_TMP_DIR/event.json" start_iso
  start_iso="$(ynara_iso_utc "$start")"
  printf '{"title":"%s","start_at":"%s","duration_min":%s,"mode":"%s"}' \
    "$title" "$start_iso" "$duration" "$mode" >"$event_body"
  ynara_request POST /v1/events "$event_body"
  [ "$YNARA_HTTP_STATUS" = "201" ] || ynara_fail_status "crear un evento"
  events=$((events + 1))
}
create_event "Reunión de equipo (demo)" "$(at_day_hour 1 13)" 30 productividad
create_event "Repaso para el parcial (demo)" "$(at_day_hour 2 21)" 90 estudio
create_event "Turno de kinesiología (demo)" "$(at_day_hour 3 15)" 45 bienestar
ynara_log "eventos creados: $events"

# 5. Recordatorios.
reminders=0
create_reminder() {
  local text="$1" at="$2"
  local reminder_body="$YNARA_TMP_DIR/reminder.json" at_iso
  at_iso="$(ynara_iso_utc "$at")"
  printf '{"text":"%s","remind_at":"%s"}' "$text" "$at_iso" >"$reminder_body"
  ynara_request POST /v1/reminders "$reminder_body"
  [ "$YNARA_HTTP_STATUS" = "201" ] || ynara_fail_status "crear un recordatorio"
  reminders=$((reminders + 1))
}
create_reminder "Pagar la factura de internet (demo)" "$(at_day_hour 1 12)"
create_reminder "Llevar el libro a la biblioteca (demo)" "$(at_day_hour 2 14)"
ynara_log "recordatorios creados: $reminders"

# 6. Pendientes (tareas). El cuerpo ya viene armado: título, horario opcional, modo y
# prioridad.
tasks=0
create_task() {
  local task_json="$1"
  local task_body="$YNARA_TMP_DIR/task.json"
  printf '%s' "$task_json" >"$task_body"
  ynara_request POST /v1/tasks "$task_body"
  [ "$YNARA_HTTP_STATUS" = "201" ] || ynara_fail_status "crear un pendiente"
  tasks=$((tasks + 1))
}
create_task "$(printf '{"title":"Preparar la presentación (demo)","scheduled_at":"%s","duration_min":60,"mode":"productividad","priority":"alta"}' \
  "$(ynara_iso_utc "$(at_day_hour 0 15)")")"
create_task '{"title":"Leer el capítulo 3 (demo)","mode":"estudio"}'
create_task '{"title":"Comprar yerba (demo)"}'
ynara_log "pendientes creados: $tasks"

ynara_log "listo: usuario $user_id con $events eventos, $reminders recordatorios y $tasks pendientes"
if [ "$show_password" = "1" ]; then
  printf 'email: %s\npassword: %s\n' "$email" "$password"
elif [ -z "$credentials_file" ]; then
  ynara_log "la contraseña no se muestra; volvé a correr con --show-password o --credentials-file para poder loguearte"
fi
