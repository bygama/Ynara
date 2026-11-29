#!/usr/bin/env bash
# DESTRUCTIVO: borra TODA la memoria (semantic, episodic y procedural) del
# usuario dueño del token, con el flujo real de POST /v1/memory/wipe:
# preview con los conteos (dry-run), confirmación humana y execute con los
# expected_* que se vieron en el preview.
#
# Ver --help para el uso.

set -euo pipefail

# shellcheck source=lib/ynara-api.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/ynara-api.sh"

usage() {
  cat <<'EOF'
Uso: bash scripts/reset-memory.sh [--dry-run] [--yes] [--allow-remote]
                                  [-h|--help]

DESTRUCTIVO e IRREVERSIBLE. Borra toda la memoria del usuario dueño del
token (no recibe un user_id: siempre es la cuenta del token).

Flujo:
  1. POST /v1/memory/wipe?dry_run=true  -> conteos por capa (no borra nada).
  2. Pide que escribas 'borrar' para confirmar.
  3. POST /v1/memory/wipe con {expected_semantic, expected_episodic,
     expected_procedural} del preview. Si la memoria cambió en el medio, la
     API responde 409, no borra nada y el script corta.

Opciones:
  --dry-run       Solo mostrar los conteos; no borra.
  --yes           No preguntar (modo no interactivo). Solo si lo pasás
                  explícitamente; sin TTY y sin --yes, el script corta.
                  Contra una API que no es local no vale.
  --allow-remote  Permitir una YNARA_API_URL que no sea localhost (tiene
                  que ser https://). La confirmación pasa a ser escribir
                  'borrar <host>', siempre en una terminal.
  -h, --help      Mostrar esta ayuda.

Entorno:
  YNARA_API_URL   URL base de la API (default http://localhost:8080).
  YNARA_TOKEN     Access token (Bearer) del usuario.
  YNARA_EMAIL     Alternativa a YNARA_TOKEN: login con email +
  YNARA_PASSWORD  contraseña. Nunca se pasan por argumento.

Se niega a correr en CI (CI con cualquier valor salvo vacío, false o 0) y
con ENVIRONMENT=production en el shell local (esa variable no dice nada
del servidor: lo que frena una URL de producción es el chequeo de
localhost).
El execute tiene rate-limit por usuario (5 por hora por default).
EOF
}

dry_run=0
assume_yes=0
allow_remote=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      dry_run=1
      shift
      ;;
    --yes)
      assume_yes=1
      shift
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

ynara_init reset-memory

# Cualquier valor de CI cuenta (GitHub pone true, otros sistemas 1 o yes),
# salvo vacío, false o 0.
case "${CI:-}" in
  "" | false | 0) ;;
  *) ynara_die "PROHIBIDO en CI." ;;
esac
if [ "${ENVIRONMENT:-development}" = "production" ]; then
  ynara_die "PROHIBIDO con ENVIRONMENT=production. Un wipe en producción lo hace el dueño desde la app, o se corre a mano con doble OK humano (regla #1)."
fi
ynara_require_local "$allow_remote"

# Contra una API que no es local no hay modo no interactivo: alguien tiene
# que escribir el host a mano.
confirm_word="borrar"
if ! ynara_is_local_url "$YNARA_API_BASE"; then
  if [ "$assume_yes" = "1" ]; then
    ynara_die "--yes no vale contra una API que no es local (host: $YNARA_API_HOST); la confirmación es interactiva"
  fi
  confirm_word="borrar $YNARA_API_HOST"
fi

# Sin TTY no hay quién confirme: cortar antes de tocar la API.
if [ "$dry_run" != "1" ] && [ "$assume_yes" != "1" ] && [ ! -t 0 ]; then
  ynara_die "no hay una terminal interactiva para confirmar; pasá --yes si de verdad querés correrlo sin preguntar"
fi

ynara_authenticate
user_id="$(ynara_current_user_id)"

# 1. Preview (read-only).
ynara_request POST "/v1/memory/wipe?dry_run=true"
[ "$YNARA_HTTP_STATUS" = "200" ] || ynara_fail_status "previsualizar el wipe"
response="$(ynara_response_file)"
semantic="$(ynara_json_int "$response" semantic)"
episodic="$(ynara_json_int "$response" episodic)"
procedural="$(ynara_json_int "$response" procedural)"
total="$(ynara_json_int "$response" total)"
if [ -z "$semantic" ] || [ -z "$episodic" ] || [ -z "$procedural" ] || [ -z "$total" ]; then
  ynara_die "la respuesta del preview no tiene los conteos esperados"
fi

ynara_log "host: $YNARA_API_HOST"
ynara_log "usuario: $user_id"
ynara_log "se borraría: semantic=$semantic episodic=$episodic procedural=$procedural (total=$total)"

if [ "$dry_run" = "1" ]; then
  ynara_log "dry-run: no se borró nada."
  exit 0
fi
if [ "$total" = "0" ]; then
  ynara_log "no hay memoria para borrar; nada que hacer."
  exit 0
fi

# 2. Confirmación humana.
if [ "$assume_yes" = "1" ]; then
  ynara_log "--yes: se omite la confirmación interactiva."
else
  printf 'Vas a BORRAR TODA la memoria del usuario %s en %s. No se puede deshacer.\n' \
    "$user_id" "$YNARA_API_HOST"
  confirm=""
  read -r -p "Escribí EXACTAMENTE '$confirm_word' para confirmar: " confirm || true
  if [ "$confirm" != "$confirm_word" ]; then
    ynara_log "abortado: no se borró nada."
    exit 1
  fi
fi

# 3. Execute con los conteos del preview como guarda de intención.
body="$YNARA_TMP_DIR/wipe-confirm.json"
printf '{"expected_semantic":%s,"expected_episodic":%s,"expected_procedural":%s}' \
  "$semantic" "$episodic" "$procedural" >"$body"
ynara_request POST /v1/memory/wipe "$body"

case "$YNARA_HTTP_STATUS" in
  200)
    response="$(ynara_response_file)"
    ynara_log "borrado: semantic=$(ynara_json_int "$response" semantic) episodic=$(ynara_json_int "$response" episodic) procedural=$(ynara_json_int "$response" procedural) (total=$(ynara_json_int "$response" total))"
    ;;
  409)
    response="$(ynara_response_file)"
    ynara_die "la memoria cambió desde el preview (ahora: semantic=$(ynara_json_int "$response" semantic) episodic=$(ynara_json_int "$response" episodic) procedural=$(ynara_json_int "$response" procedural)); no se borró nada. Corré el script de nuevo."
    ;;
  *)
    ynara_fail_status "ejecutar el wipe"
    ;;
esac
