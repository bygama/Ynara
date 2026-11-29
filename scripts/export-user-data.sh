#!/usr/bin/env bash
# Exporta los datos del usuario dueño del token a un archivo JSON: la cuenta
# entera vía GET /v1/users/me/export, o solo la memoria vía
# GET /v1/memory/export (--memory-only).
#
# Ver --help para el uso.

set -euo pipefail

# shellcheck source=lib/ynara-api.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/ynara-api.sh"

usage() {
  cat <<'EOF'
Uso: bash scripts/export-user-data.sh [--memory-only] [-o ARCHIVO]
                                      [--force] [-h|--help]

Exporta los datos del usuario dueño del token y guarda el JSON versionado
que devuelve la API.

  - Por default, la cuenta entera: GET /v1/users/me/export (perfil, memoria,
    sesiones, turnos que todavía no se borraron, agenda, tareas,
    recordatorios y dispositivos; sin credenciales).
  - Con --memory-only, solo la memoria: GET /v1/memory/export (semantic,
    episodic y procedural).

Opciones:
  --memory-only         Exportar solo la memoria.
  -o, --output ARCHIVO  Dónde guardar el JSON. Default, en la raíz del repo
                        (exports/ está en .gitignore):
                        exports/account-<user_id>-<YYYYmmdd-HHMMSS>.json, o
                        exports/memory-<user_id>-<YYYYmmdd-HHMMSS>.json con
                        --memory-only.
  --force               Pisar ARCHIVO si ya existe.
  -h, --help            Mostrar esta ayuda.

Entorno:
  YNARA_API_URL   URL base de la API (default http://localhost:8080). Si no
                  es local, tiene que ser https://.
  YNARA_TOKEN     Access token (Bearer) del usuario a exportar.
  YNARA_EMAIL     Alternativa a YNARA_TOKEN: login con email +
  YNARA_PASSWORD  contraseña. Nunca se pasan por argumento.

Notas:
  - El archivo trae los datos DESCIFRADOS, en texto plano. Se crea con
    permisos 0600 donde el sistema de archivos lo soporta (en Windows
    hereda los permisos de la carpeta). No lo subas ni lo compartas.
  - Los dos exports comparten un rate-limit por usuario (5 por hora por
    default): bajar la cuenta y después la memoria gasta dos.
EOF
}

scope="account"
output=""
force=0
while [ $# -gt 0 ]; do
  case "$1" in
    --memory-only)
      scope="memory"
      shift
      ;;
    -o | --output)
      [ $# -ge 2 ] || ynara_die "$1 necesita un archivo"
      output="$2"
      shift 2
      ;;
    --force)
      force=1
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

if [ "$scope" = "memory" ]; then
  endpoint="/v1/memory/export"
  what="la memoria"
else
  endpoint="/v1/users/me/export"
  what="la cuenta"
fi

ynara_init export-user-data
ynara_authenticate

user_id="$(ynara_current_user_id)"

if [ -z "$output" ]; then
  output="$(ynara_repo_root)/exports/${scope}-${user_id}-$(date +%Y%m%d-%H%M%S).json"
fi
if [ -e "$output" ] && [ "$force" != "1" ]; then
  ynara_die "el archivo de salida ya existe; usá --force para pisarlo u otro -o"
fi

ynara_log "exportando $what del usuario $user_id (host: $YNARA_API_HOST)"
ynara_request GET "$endpoint"
[ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "exportar $what"

response="$(ynara_response_file)"
if ! grep -q '"version"' "$response"; then
  ynara_die "la respuesta del export no tiene el formato esperado (falta version)"
fi

mkdir -p "$(dirname "$output")"
# umask 077 (ynara_init): el archivo nace 0600 donde el sistema de archivos
# lo respeta. chmod por si ya existía.
cat "$response" >"$output"
chmod 600 "$output" 2>/dev/null || true

bytes="$(wc -c <"$output" | tr -d '[:space:]')"
ynara_log "listo: $output ($bytes bytes)"
ynara_log "atención: el archivo tiene los datos en texto plano; tratalo como dato sensible"
