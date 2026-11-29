#!/usr/bin/env bash
# Helpers compartidos por los scripts operativos que hablan con la API de
# Ynara (export-user-data.sh, reset-memory.sh, seed-db.sh). Se carga con
# `source`; no se ejecuta solo.
#
# Contrato:
# - La URL sale de YNARA_API_URL (default http://localhost:8080).
# - El token sale de YNARA_TOKEN, o de un login con YNARA_EMAIL +
#   YNARA_PASSWORD. Nunca por argumento: así no queda en el historial
#   del shell ni en la lista de procesos.
# - El header Authorization y los bodies con credenciales viajan a curl
#   por archivos temporales privados (umask 077), nunca por argv.
# - Jamás se imprime el body de una respuesta (puede traer contenido del
#   usuario). Los mensajes solo llevan status HTTP, ids opacos y conteos
#   (regla #4).
# - Sin jq: los campos que se leen son planos (strings y enteros), así que
#   alcanza con sed. Ver ynara_json_str para lo que eso supone.

YNARA_SCRIPT_NAME="ynara"
YNARA_TMP_DIR=""
YNARA_API_BASE=""
YNARA_API_HOST=""
YNARA_HTTP_STATUS=""
YNARA_HAS_TOKEN=0

ynara_log() {
  printf '[%s] %s\n' "$YNARA_SCRIPT_NAME" "$*"
}

ynara_die() {
  printf '[%s] error: %s\n' "$YNARA_SCRIPT_NAME" "$*" >&2
  exit 1
}

ynara_cleanup() {
  if [ -n "$YNARA_TMP_DIR" ] && [ -d "$YNARA_TMP_DIR" ]; then
    rm -rf "$YNARA_TMP_DIR"
  fi
}

# Devuelve la ruta en el formato que entiende curl. En Git Bash (Windows)
# curl es un binario nativo y no siempre traduce rutas tipo /tmp/...
_ynara_native_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

# Extrae el host de una URL http(s), en minúsculas. Vacío si la URL trae
# userinfo (user@host) o no se puede parsear: el llamador lo trata como
# "no local".
ynara_url_host() {
  local rest="$1"
  case "$rest" in
    http://*) rest="${rest#http://}" ;;
    https://*) rest="${rest#https://}" ;;
    *) return 0 ;;
  esac
  rest="${rest%%/*}"
  rest="${rest%%\?*}"
  rest="${rest%%#*}"
  case "$rest" in
    *@*) return 0 ;;
  esac
  local host
  if [ "${rest#\[}" != "$rest" ]; then
    host="${rest%%]*}]"
    # Después del corchete solo puede venir el puerto (o nada).
    case "${rest#"$host"}" in
      "" | :*) ;;
      *) return 0 ;;
    esac
  else
    host="${rest%%:*}"
  fi
  printf '%s' "$host" | tr '[:upper:]' '[:lower:]'
}

# 0 si la URL apunta a la máquina local (localhost, 127.0.0.1 o [::1]).
ynara_is_local_url() {
  case "$(ynara_url_host "$1")" in
    localhost | 127.0.0.1 | "[::1]") return 0 ;;
    *) return 1 ;;
  esac
}

# Inicializa el script: nombre para los mensajes, dir temporal privado,
# URL base validada. Uso: ynara_init <nombre>
ynara_init() {
  YNARA_SCRIPT_NAME="$1"
  command -v curl >/dev/null 2>&1 || ynara_die "falta curl en el PATH"
  umask 077
  YNARA_TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ynara-${YNARA_SCRIPT_NAME}.XXXXXX")"
  trap ynara_cleanup EXIT

  local url="${YNARA_API_URL:-http://localhost:8080}"
  while [ "${url%/}" != "$url" ]; do
    url="${url%/}"
  done
  case "$url" in
    http://* | https://*) ;;
    *) ynara_die "YNARA_API_URL tiene que empezar con http:// o https://" ;;
  esac
  # La base se concatena con el path de cada request: un ? o un # la
  # cortaría y todas las requests irían a otro lado.
  case "$url" in
    *\?* | *#*) ynara_die "YNARA_API_URL no puede traer ? ni #: es solo la base (esquema, host y puerto)" ;;
  esac
  YNARA_API_HOST="$(ynara_url_host "$url")"
  [ -n "$YNARA_API_HOST" ] || ynara_die "YNARA_API_URL no es una URL válida (¿trae usuario@host?)"
  # Fuera de la máquina local, el token y la contraseña no viajan en claro.
  if ! ynara_is_local_url "$url"; then
    case "$url" in
      https://*) ;;
      *) ynara_die "una API que no es local tiene que ir por https:// (host: $YNARA_API_HOST)" ;;
    esac
  fi
  YNARA_API_BASE="$url"
}

# Corta si la URL no es local, salvo que el script reciba allow_remote=1.
# Uso: ynara_require_local <allow_remote>
ynara_require_local() {
  if ynara_is_local_url "$YNARA_API_BASE"; then
    return 0
  fi
  if [ "${1:-0}" = "1" ]; then
    ynara_log "atención: la API no es local (host: $YNARA_API_HOST); seguís porque pasaste --allow-remote"
    return 0
  fi
  ynara_die "la API no es local (host: $YNARA_API_HOST). Este script solo corre contra localhost; si de verdad querés otro destino, pasá --allow-remote (producción requiere doble OK humano, regla #1)"
}

# Escapa un string para meterlo entre comillas en un JSON. Rechaza
# caracteres de control (no tienen sentido en emails ni contraseñas).
ynara_json_escape() {
  local s="$1"
  case "$s" in
    *[[:cntrl:]]*) ynara_die "un valor trae caracteres de control; no se puede mandar" ;;
  esac
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '%s' "$s"
}

# Lee un campo string del JSON en un archivo. Uso: ynara_json_str <archivo> <clave>
#
# Ojo: no entiende anidamiento. Devuelve la ÚLTIMA aparición de la clave en
# la línea, a cualquier profundidad. Sirve para respuestas donde la clave
# que se busca es única o va al final (access_token del login, id de
# UserOut, que viene después de preferences); los ids se validan además con
# ynara_require_uuid.
ynara_json_str() {
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p" "$1"
}

# Lee un campo entero del JSON en un archivo. Uso: ynara_json_int <archivo> <clave>
ynara_json_int() {
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\\(-\\{0,1\\}[0-9][0-9]*\\).*/\\1/p" "$1"
}

# Archivo con el body de la última respuesta (privado, se borra al salir).
ynara_response_file() {
  printf '%s' "$YNARA_TMP_DIR/response.json"
}

# Segundos del Retry-After de la última respuesta (vacío si no vino).
ynara_retry_after() {
  sed -n 's/^[Rr][Ee][Tt][Rr][Yy]-[Aa][Ff][Tt][Ee][Rr]:[[:space:]]*\([0-9][0-9]*\).*/\1/p' \
    "$YNARA_TMP_DIR/response.headers" 2>/dev/null || true
}

# Guarda el token para las requests siguientes (en un archivo privado,
# nunca en argv). Uso: ynara_set_token <token>
ynara_set_token() {
  case "$1" in
    *[[:space:]]* | "") ynara_die "el token está vacío o trae espacios" ;;
  esac
  printf 'Authorization: Bearer %s\n' "$1" >"$YNARA_TMP_DIR/auth.header"
  YNARA_HAS_TOKEN=1
}

# Hace una request a la API. Deja el status en YNARA_HTTP_STATUS y el body
# en ynara_response_file. Corta si no hay conexión.
# Uso: ynara_request <METODO> <PATH> [ARCHIVO_BODY_JSON]
ynara_request() {
  local method="$1" path="$2" body_file="${3:-}"
  local response headers
  response="$(ynara_response_file)"
  headers="$YNARA_TMP_DIR/response.headers"
  : >"$response"
  : >"$headers"

  # --disable tiene que ir primero: curl no lee el .curlrc del operador
  # (podría apagar TLS, sumar un proxy o mandar trazas a un archivo). Contra
  # la máquina local, --noproxy evita que un proxy del entorno reciba el
  # token en claro; un destino remoto va por https y puede necesitarlo.
  local args=(
    --disable
    --silent --show-error
    --request "$method"
    --output "$(_ynara_native_path "$response")"
    --dump-header "$(_ynara_native_path "$headers")"
    --write-out '%{http_code}'
    --connect-timeout 5
    --max-time 120
    --header 'Accept: application/json'
  )
  if ynara_is_local_url "$YNARA_API_BASE"; then
    args+=(--noproxy '*')
  fi
  if [ "$YNARA_HAS_TOKEN" = "1" ]; then
    args+=(--header "@$(_ynara_native_path "$YNARA_TMP_DIR/auth.header")")
  fi
  if [ -n "$body_file" ]; then
    args+=(
      --header 'Content-Type: application/json'
      --data-binary "@$(_ynara_native_path "$body_file")"
    )
  fi

  local code
  if ! code="$(curl "${args[@]}" "$YNARA_API_BASE$path" 2>/dev/null)"; then
    ynara_die "no se pudo hablar con la API (host: $YNARA_API_HOST). ¿Está levantada? (make dev-backend)"
  fi
  YNARA_HTTP_STATUS="$code"
}

# Corta con un mensaje neutro según el status de la última respuesta. No
# imprime el body. Uso: ynara_fail_status <qué se estaba haciendo>
ynara_fail_status() {
  local what="$1" code="$YNARA_HTTP_STATUS"
  case "$code" in
    401) ynara_die "$what: 401, token inválido o vencido (renová YNARA_TOKEN o usá YNARA_EMAIL + YNARA_PASSWORD)" ;;
    403) ynara_die "$what: 403, el token no tiene permiso para esto" ;;
    404) ynara_die "$what: 404, el endpoint no existe en esta API (¿versión vieja?)" ;;
    422) ynara_die "$what: 422, la API rechazó el request por validación" ;;
    429)
      local wait
      wait="$(ynara_retry_after)"
      ynara_die "$what: 429, rate-limit alcanzado${wait:+; reintentá en ${wait}s}"
      ;;
    5*) ynara_die "$what: $code, error del servidor (mirá los logs del backend)" ;;
    *) ynara_die "$what: status HTTP inesperado $code" ;;
  esac
}

# Login con email + contraseña. Uso: ynara_login <email> <password>
ynara_login() {
  local body="$YNARA_TMP_DIR/login.json"
  local email password
  # Asignación separada del `local` para que set -e corte si el escape falla.
  email="$(ynara_json_escape "$1")"
  password="$(ynara_json_escape "$2")"
  printf '{"email":"%s","password":"%s"}' "$email" "$password" >"$body"
  ynara_request POST /v1/auth/token "$body"
  rm -f "$body"
  case "$YNARA_HTTP_STATUS" in
    200) ;;
    401) ynara_die "login: 401, email o contraseña incorrectos" ;;
    *) ynara_fail_status "login" ;;
  esac
  local token
  token="$(ynara_json_str "$(ynara_response_file)" access_token)"
  [ -n "$token" ] || ynara_die "login: la respuesta no trae access_token"
  ynara_set_token "$token"
}

# Resuelve la autenticación desde el entorno: YNARA_TOKEN tiene prioridad;
# si no, login con YNARA_EMAIL + YNARA_PASSWORD.
ynara_authenticate() {
  if [ -n "${YNARA_TOKEN:-}" ]; then
    ynara_set_token "$YNARA_TOKEN"
    return 0
  fi
  if [ -n "${YNARA_EMAIL:-}" ] && [ -n "${YNARA_PASSWORD:-}" ]; then
    ynara_login "$YNARA_EMAIL" "$YNARA_PASSWORD"
    return 0
  fi
  ynara_die "falta autenticación: exportá YNARA_TOKEN, o YNARA_EMAIL y YNARA_PASSWORD"
}

# Corta si el valor no tiene forma de UUID. Uso: ynara_require_uuid <valor> <de dónde salió>
ynara_require_uuid() {
  local hex='[0-9a-fA-F]'
  local re="^${hex}{8}-${hex}{4}-${hex}{4}-${hex}{4}-${hex}{12}$"
  [[ "$1" =~ $re ]] || ynara_die "$2: el id no tiene forma de UUID"
}

# Imprime el id (UUID opaco) del usuario dueño del token.
ynara_current_user_id() {
  ynara_request GET /v1/auth/me
  [ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "leer el usuario actual"
  local user_id
  user_id="$(ynara_json_str "$(ynara_response_file)" id)"
  [ -n "$user_id" ] || ynara_die "la respuesta de /v1/auth/me no trae id"
  ynara_require_uuid "$user_id" "/v1/auth/me"
  printf '%s' "$user_id"
}

# Fecha ISO-8601 en UTC para un epoch. GNU date (Linux, Git Bash) o BSD
# date (macOS).
ynara_iso_utc() {
  date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null \
    || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ
}

# Raíz del repo (para dejar los archivos en exports/, que está gitignored).
ynara_repo_root() {
  local here
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  printf '%s' "$here"
}
