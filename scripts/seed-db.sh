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
Uso: bash scripts/seed-db.sh [--sample] [--with-memory] [--dry-run]
                             [--show-password] [--credentials-file ARCHIVO]
                             [--allow-remote] [-h|--help]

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
  --sample                  Cuenta de muestra para mostrar el producto: la
                            persona de la demo (Mateo, diseñador en una agencia
                            que cursa Estadística de noche y escribe la tesis)
                            con ~3 semanas de agenda (una hacia atrás y dos
                            hacia adelante, con la semana tipo como eventos
                            recurrentes y un evento de día completo), 10
                            pendientes (algunos hechos), 8 recordatorios (uno
                            hecho, uno vencido) y, vía el onboarding, memoria.
                            Las fechas son relativas a hoy y en hora de
                            Buenos Aires. Implica --with-memory. No hay
                            charlas ni memoria episódica: no se pueden crear por
                            la API sin inferencia.
  --with-memory             Sembrar memoria vía el onboarding. Usa el
                            embedder que tenga configurado el backend
                            (EMBEDDING_BACKEND=fake en local por default).
  --dry-run                 No habla con la API: imprime los requests que
                            mandaría (sin credenciales) y los conteos.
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
por usuario (120 por minuto cada uno; --sample queda lejos); si salta un 429,
esperá el Retry-After y volvé a correr.
EOF
}

with_memory=0
show_password=0
credentials_file=""
allow_remote=0
sample=0
dry_run=0
while [ $# -gt 0 ]; do
  case "$1" in
    --sample)
      sample=1
      with_memory=1
      shift
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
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

# Request a la API. Con --dry-run no sale a la red: imprime método, ruta y body
# (todo sintético; el de /v1/auth/* se omite porque lleva credenciales) y deja
# un status y un id de mentira para que el resto del flujo siga igual.
seed_request() {
  if [ "$dry_run" != "1" ]; then
    ynara_request "$@"
    return
  fi
  local method="$1" path="$2" body_file="${3:-}"
  case "$path" in
    /v1/auth/*) printf '[dry-run] %s %s (body con credenciales, no se muestra)\n' "$method" "$path" ;;
    *) printf '[dry-run] %s %s %s\n' "$method" "$path" "$(cat "${body_file:-/dev/null}")" ;;
  esac
  case "$method:$path" in
    PATCH:* | *:/v1/onboarding | *:/v1/auth/token) YNARA_HTTP_STATUS=200 ;;
    *) YNARA_HTTP_STATUS=201 ;;
  esac
  printf '{"id":"00000000-0000-4000-8000-000000000001"}' >"$(ynara_response_file)"
}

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
display_name="Demo"
if [ "$sample" = "1" ]; then
  display_name="Mateo"
fi

# 1. Registro.
body="$YNARA_TMP_DIR/register.json"
password_json="$(ynara_json_escape "$password")"
if [ -n "${YNARA_INVITE_CODE:-}" ]; then
  invite_json="$(ynara_json_escape "$YNARA_INVITE_CODE")"
  printf '{"email":"%s","password":"%s","display_name":"%s","invite_code":"%s"}' \
    "$email" "$password_json" "$display_name" "$invite_json" >"$body"
else
  printf '{"email":"%s","password":"%s","display_name":"%s"}' "$email" "$password_json" "$display_name" >"$body"
fi
seed_request POST /v1/auth/register "$body"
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

if [ -n "$credentials_file" ] && [ "$dry_run" != "1" ]; then
  mkdir -p "$(dirname "$credentials_file")"
  printf 'YNARA_EMAIL=%s\nYNARA_PASSWORD=%s\n' "$email" "$password" >"$credentials_file"
  chmod 600 "$credentials_file" 2>/dev/null || true
  ynara_log "credenciales guardadas en $credentials_file (texto plano; no lo compartas)"
fi

# 2. Login.
if [ "$dry_run" = "1" ]; then
  ynara_log "[dry-run] POST /v1/auth/token (body con credenciales, no se muestra)"
else
  ynara_login "$email" "$password"
fi

# 3. Onboarding (operativo siempre; ánimo + "sobre vos" solo con --with-memory).
body="$YNARA_TMP_DIR/onboarding.json"
if [ "$sample" = "1" ]; then
  cat >"$body" <<'EOF'
{"display_name":"Mateo","interested_modes":["productividad","estudio","bienestar","vida","memoria"],"a11y":{"text_size":"md","high_contrast":false,"motion":"auto"},"mood":["cansado","con ganas"],"mood_free_text":"Semana de parciales y con la tesis a medio camino (dato de prueba)","about":{"dedication":"ambos","study_what":"Estadística de noche y la tesis, capítulo 3, con la profesora Ruiz (dato de prueba)","work_what":"Diseño en una agencia; el cliente grande del año es una cadena de librerías (dato de prueba)","purpose":"Ordenar la semana entre la agencia, la facu y la tesis (dato de prueba)","interests":"Yoga, fútbol 5 con amigos y almorzar los domingos con mamá y Sofi (dato de prueba)"}}
EOF
elif [ "$with_memory" = "1" ]; then
  cat >"$body" <<'EOF'
{"display_name":"Demo","interested_modes":["productividad","estudio"],"a11y":{"text_size":"md","high_contrast":false,"motion":"auto"},"mood":["con energía"],"about":{"dedication":"ambos","study_what":"Programación (dato de prueba)","work_what":"Soporte técnico (dato de prueba)","purpose":"Ordenar la semana (dato de prueba)","interests":"Ajedrez y running (dato de prueba)"}}
EOF
else
  cat >"$body" <<'EOF'
{"display_name":"Demo","interested_modes":["productividad","estudio"],"a11y":{"text_size":"md","high_contrast":false,"motion":"auto"}}
EOF
fi
seed_request POST /v1/onboarding "$body"
[ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "completar el onboarding"
if [ "$with_memory" = "1" ]; then
  ynara_log "onboarding completo (con siembra de memoria)"
else
  ynara_log "onboarding completo (sin memoria; usá --with-memory para sembrarla)"
fi

events=0
reminders=0
tasks=0

# POST de un evento con el body ya armado. Uso: post_event <json>
post_event() {
  local event_body="$YNARA_TMP_DIR/event.json"
  printf '%s' "$1" >"$event_body"
  seed_request POST /v1/events "$event_body"
  [ "$YNARA_HTTP_STATUS" = "201" ] || ynara_fail_status "crear un evento"
  events=$((events + 1))
}

# POST de un recordatorio; deja su id en $created_id. Uso: post_reminder <texto> <epoch>
post_reminder() {
  local reminder_body="$YNARA_TMP_DIR/reminder.json" text_json
  text_json="$(ynara_json_escape "$1")"
  printf '{"text":"%s","remind_at":"%s"}' "$text_json" "$(ynara_iso_utc "$2")" >"$reminder_body"
  seed_request POST /v1/reminders "$reminder_body"
  [ "$YNARA_HTTP_STATUS" = "201" ] || ynara_fail_status "crear un recordatorio"
  created_id="$(ynara_json_str "$(ynara_response_file)" id)"
  reminders=$((reminders + 1))
}

# POST de un pendiente con el body ya armado; deja su id en $created_id.
post_task() {
  local task_body="$YNARA_TMP_DIR/task.json"
  printf '%s' "$1" >"$task_body"
  seed_request POST /v1/tasks "$task_body"
  [ "$YNARA_HTTP_STATUS" = "201" ] || ynara_fail_status "crear un pendiente"
  created_id="$(ynara_json_str "$(ynara_response_file)" id)"
  tasks=$((tasks + 1))
}

# Marca como hecho un pendiente o un recordatorio. Uso: mark_done <tasks|reminders> <id>
mark_done() {
  local done_body="$YNARA_TMP_DIR/done.json"
  ynara_require_uuid "$2" "alta de $1"
  printf '{"status":"done"}' >"$done_body"
  seed_request PATCH "/v1/$1/$2" "$done_body"
  [ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "marcar como hecho"
}

created_id=""

if [ "$sample" != "1" ]; then
  # Epoch del día D a la hora H (UTC), contando desde hoy.
  at_day_hour() {
    local day_start=$((now - now % 86400))
    printf '%s' $((day_start + $1 * 86400 + $2 * 3600))
  }

  # 4. Eventos.
  create_event() {
    local title="$1" start="$2" duration="$3" mode="$4"
    post_event "$(printf '{"title":"%s","start_at":"%s","duration_min":%s,"mode":"%s"}' \
      "$title" "$(ynara_iso_utc "$start")" "$duration" "$mode")"
  }
  create_event "Reunión de equipo (demo)" "$(at_day_hour 1 13)" 30 productividad
  create_event "Repaso para el parcial (demo)" "$(at_day_hour 2 21)" 90 estudio
  create_event "Turno de kinesiología (demo)" "$(at_day_hour 3 15)" 45 bienestar
  ynara_log "eventos creados: $events"

  # 5. Recordatorios.
  post_reminder "Pagar la factura de internet (demo)" "$(at_day_hour 1 12)"
  post_reminder "Llevar el libro a la biblioteca (demo)" "$(at_day_hour 2 14)"
  ynara_log "recordatorios creados: $reminders"

  # 6. Pendientes (tareas). El cuerpo ya viene armado: título, horario opcional, modo y
  # prioridad.
  post_task "$(printf '{"title":"Preparar la presentación (demo)","scheduled_at":"%s","duration_min":60,"mode":"productividad","priority":"alta"}' \
    "$(ynara_iso_utc "$(at_day_hour 0 15)")")"
  post_task '{"title":"Leer el capítulo 3 (demo)","mode":"estudio"}'
  post_task '{"title":"Comprar yerba (demo)"}'
  ynara_log "pendientes creados: $tasks"
else
  # ---- Cuenta de muestra: la persona de docs/prototypes/demo/js/data.js ----
  # Todo en hora de Buenos Aires (UTC-3 fijo, sin horario de verano), así los
  # recurrentes no se corren y "hoy" es el día local de Mateo.
  tz_name="America/Argentina/Buenos_Aires"
  tz_offset=10800
  today_n=$(((now - tz_offset) / 86400)) # días desde 1970-01-01 en hora local
  midnight_utc=$((today_n * 86400 + tz_offset))

  # Epoch (UTC) del día D (0 = hoy, negativo = pasado) a la hora local HH:MM.
  local_epoch() {
    local hh="${2%%:*}" mm="${2##*:}"
    printf '%s' $((midnight_utc + $1 * 86400 + 10#$hh * 3600 + 10#$mm * 60))
  }
  # Día de la semana del día D: 0 = domingo ... 6 = sábado (1970-01-01 fue jueves).
  dow_of() {
    printf '%s' $(((today_n + $1 + 4) % 7))
  }

  # Evento puntual. Uso: sample_event <día> <HH:MM> <duración> <modo> <título> [lugar] [all_day]
  sample_event() {
    local json
    json="{\"title\":\"$(ynara_json_escape "$5")\",\"start_at\":\"$(ynara_iso_utc "$(local_epoch "$1" "$2")")\",\"duration_min\":$3,\"mode\":\"$4\",\"time_zone\":\"$tz_name\""
    if [ -n "${6:-}" ]; then
      json+=",\"location\":\"$(ynara_json_escape "$6")\""
    fi
    if [ "${7:-0}" = "1" ]; then
      json+=",\"all_day\":true"
    fi
    post_event "$json}"
  }

  # Serie semanal que arranca en la primera ocurrencia desde hace 7 días y dura 3
  # semanas (COUNT = 3 por cada día de la semana de la regla).
  # Uso: sample_series <HH:MM> <duración> <modo> <título> <lugar|""> <BYDAY: MO,WE> <dows: "1 3">
  sample_series() {
    local d first="" dw n=0 json
    for dw in $7; do n=$((n + 1)); done
    for d in -7 -6 -5 -4 -3 -2 -1; do
      for dw in $7; do
        if [ "$(dow_of "$d")" = "$dw" ]; then
          first="$d"
          break 2
        fi
      done
    done
    [ -n "$first" ] || ynara_die "no se pudo ubicar el primer día de la serie '$4'"
    json="{\"title\":\"$(ynara_json_escape "$4")\",\"start_at\":\"$(ynara_iso_utc "$(local_epoch "$first" "$1")")\",\"duration_min\":$2,\"mode\":\"$3\",\"time_zone\":\"$tz_name\""
    if [ -n "$5" ]; then
      json+=",\"location\":\"$(ynara_json_escape "$5")\""
    fi
    json+=",\"recurrence\":[\"RRULE:FREQ=WEEKLY;BYDAY=$6;COUNT=$((3 * n))\"]"
    post_event "$json}"
  }

  # Pendiente. Uso: sample_task <día> <HH:MM> <modo> <prioridad> <hecho 0|1> <duración|""> <título>
  sample_task() {
    local json
    json="{\"title\":\"$(ynara_json_escape "$7")\",\"scheduled_at\":\"$(ynara_iso_utc "$(local_epoch "$1" "$2")")\",\"mode\":\"$3\",\"priority\":\"$4\""
    if [ -n "$6" ]; then
      json+=",\"duration_min\":$6"
    fi
    post_task "$json}"
    if [ "$5" = "1" ]; then
      mark_done tasks "$created_id"
    fi
  }

  # Recordatorio. Uso: sample_reminder <día> <HH:MM> <hecho 0|1> <texto>
  sample_reminder() {
    post_reminder "$4" "$(local_epoch "$1" "$2")"
    if [ "$3" = "1" ]; then
      mark_done reminders "$created_id"
    fi
  }

  # Huso del usuario: lo usa Hoy para cortar el día.
  body="$YNARA_TMP_DIR/user.json"
  printf '{"time_zone":"%s"}' "$tz_name" >"$body"
  seed_request PATCH /v1/users/me "$body"
  [ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "guardar el huso horario"

  # 4. Agenda: la semana tipo como series semanales (3 semanas cada una).
  sample_series "09:30" 20 productividad "Standup de la agencia" "Meet" "MO,TU,WE,TH,FR" "1 2 3 4 5"
  sample_series "07:30" 45 estudio "Bloque de tesis: capítulo 3" "Casa" "MO,WE" "1 3"
  sample_series "19:00" 120 estudio "Clase de Estadística" "Aula 204" "MO,WE" "1 3"
  sample_series "19:00" 120 estudio "Taller de tesis" "Aula 112" "TH" "4"
  sample_series "18:30" 60 bienestar "Yoga" "Estudio Flor de Loto" "TU" "2"
  sample_series "20:00" 90 vida "Fútbol 5 con el grupo de siempre" "Cancha de Palermo" "FR" "5"
  sample_series "10:00" 90 estudio "Tesis: revisar y cerrar la semana" "Casa" "SA" "6"
  sample_series "13:00" 150 vida "Almuerzo en lo de mamá" "Villa Urquiza" "SU" "0"

  # Lo puntual: un par de cosas de la semana pasada, hoy y las próximas dos semanas.
  sample_event -4 "11:00" 60 productividad "Reunión con Caro: propuesta para la librería" "Agencia"
  sample_event -2 "21:00" 180 vida "Cumple de Juli" "Lo de Juli"
  if [ "$(dow_of 0)" -ge 1 ] && [ "$(dow_of 0)" -le 5 ]; then
    sample_event 0 "11:00" 60 productividad "Reunión con el cliente: propuesta" "Oficina"
    sample_event 0 "13:00" 60 productividad "Almuerzo con Caro" "Bodegón de la esquina"
    sample_event 0 "16:00" 45 productividad "Revisión de piezas con el equipo" "Oficina"
    sample_event 0 "21:30" 20 vida "Llamada con Sofi"
  else
    sample_event 0 "08:30" 45 bienestar "Caminata por la costanera" "Costanera Norte"
    sample_event 0 "15:30" 60 estudio "Repaso de Estadística: unidad 3" "Casa"
    sample_event 0 "21:00" 120 vida "Cine con Juli" "Cine Lorca"
  fi
  sample_event 1 "10:00" 30 productividad "Entrega del informe mensual" "Agencia"
  sample_event 3 "21:00" 180 vida "Cumple de Sofi" "Lo de Sofi"
  sample_event 5 "14:00" 120 estudio "Parcial de Estadística" "Aula Magna"
  sample_event 7 "08:30" 30 bienestar "Turno con la médica clínica" "Centro médico Belgrano"
  sample_event 9 "17:00" 60 estudio "Reunión de tesis con la profesora Ruiz" "Facultad"
  sample_event 10 "12:00" 30 productividad "Entrega de piezas a la librería" "Agencia"
  sample_event 11 "00:00" 1440 vida "Cumpleaños de mamá" "" 1
  sample_event 12 "21:00" 120 vida "Cena con Caro" "San Telmo"
  ynara_log "eventos creados: $events"

  # 5. Recordatorios (uno hecho y uno vencido).
  sample_reminder -3 "17:00" 1 "Mandar la factura de la agencia"
  sample_reminder -1 "12:00" 0 "Devolver el libro a la biblioteca"
  sample_reminder 0 "10:30" 0 "Llevar la notebook cargada a la reunión"
  sample_reminder 0 "18:30" 0 "Mirar opciones de regalo para Sofi"
  sample_reminder 0 "22:45" 0 "Cortar pantallas: mañana arrancás temprano"
  sample_reminder 1 "09:00" 0 "Pagar la cuota de yoga"
  sample_reminder 5 "12:30" 0 "Llevar la calculadora al parcial"
  sample_reminder 6 "10:00" 0 "Confirmar el turno con la médica"
  ynara_log "recordatorios creados: $reminders"

  # 6. Pendientes (dos hechos y uno vencido).
  sample_task 0 "11:00" productividad alta 0 60 "Cerrar la propuesta del cliente"
  sample_task 0 "15:00" estudio normal 0 "" "Repasar la unidad 3 de Estadística"
  sample_task 0 "18:00" productividad normal 1 "" "Responder el mail de la facultad"
  sample_task 2 "12:00" vida normal 0 "" "Comprar el regalo de Sofi"
  sample_task -1 "18:00" productividad normal 0 "" "Pagar la tarjeta"
  sample_task -2 "10:00" bienestar normal 1 "" "Pedir turno con la médica"
  sample_task 0 "12:00" vida normal 0 "" "Reservar la cancha del viernes"
  sample_task 3 "09:00" estudio normal 0 "" "Armar el resumen de la unidad 4"
  sample_task 6 "18:00" estudio normal 0 "" "Mandarle el capítulo 3 a la profesora Ruiz"
  sample_task 9 "10:00" productividad normal 0 "" "Actualizar el portfolio"
  ynara_log "pendientes creados: $tasks"
fi

ynara_log "listo: usuario $user_id con $events eventos, $reminders recordatorios y $tasks pendientes"
if [ "$dry_run" = "1" ]; then
  ynara_log "[dry-run] no se llamó a la API ni se creó nada"
elif [ "$show_password" = "1" ]; then
  printf 'email: %s\npassword: %s\n' "$email" "$password"
elif [ -z "$credentials_file" ]; then
  ynara_log "la contraseña no se muestra; volvé a correr con --show-password o --credentials-file para poder loguearte"
fi
