"""Tests de los scripts operativos de shell contra un mock HTTP local.

``scripts/export-user-data.sh``, ``scripts/reset-memory.sh`` y ``scripts/seed-db.sh``
hablan con la API por ``curl``. Acá se los corre de verdad (``bash`` + ``subprocess``)
contra un ``http.server`` de la stdlib en 127.0.0.1 que responde con datos
sintéticos y guarda cada request. Así se fija lo que más fácil se rompe y ningún
test de Python ve: la confirmación del wipe, el chequeo de localhost, los
``expected_*`` del execute, el 409 sin reintento y que nunca se imprima el body
de una respuesta.

Se saltean si no hay ``bash`` o ``curl`` en el PATH (o si el ``bash`` de Windows es
el de WSL, que no ve las rutas del repo). Sin DB, sin red: el mock solo escucha en
loopback y las URLs remotas de los tests cortan antes de salir.

Las respuestas llevan ``_SECRET`` para comprobar que no aparece en la salida.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import stat
import subprocess
import sys
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from app.enums import TaskPriority
from app.schemas.auth import LoginRequest, RegisterRequest
from app.schemas.calendar_event import EventCreate
from app.schemas.memory_api import MemoryWipeConfirm
from app.schemas.onboarding import OnboardingIntake
from app.schemas.reminder import ReminderCreate
from app.schemas.task import TaskCreate

_REPO_ROOT = Path(__file__).resolve().parents[4]
_SCRIPTS = _REPO_ROOT / "scripts"
_SECRET = "SECRETO-SINTETICO-NO-IMPRIMIR"
_TOKEN = "token-sintetico-de-test"
_USER_ID = str(uuid.UUID("6f1c2a4e-0000-4000-8000-00000000abcd"))


def _bash() -> str | None:
    found = shutil.which("bash")
    if found is None or shutil.which("curl") is None:
        return None
    if sys.platform == "win32" and "system32" in found.lower():
        return None
    return found


_BASH = _bash()
pytestmark = pytest.mark.skipif(_BASH is None, reason="hace falta bash y curl")
# Los permisos 0600 solo valen donde el sistema de archivos los respeta (no NTFS).
_posix_only = pytest.mark.skipif(os.name != "posix", reason="permisos POSIX")


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


@dataclass
class _Recorded:
    method: str
    path: str
    headers: dict[str, str]
    body: str


@dataclass
class _Mock:
    """Rutas ``(método, path con query) -> (status, body, headers)`` y lo recibido."""

    routes: dict[tuple[str, str], tuple[int, Any, dict[str, str]]] = field(default_factory=dict)
    requests: list[_Recorded] = field(default_factory=list)
    url: str = ""

    def route(
        self, method: str, path: str, status: int, body: Any, headers: dict[str, str] | None = None
    ) -> None:
        self.routes[(method, path)] = (status, body, headers or {})

    def calls(self, method: str, path: str) -> list[_Recorded]:
        return [r for r in self.requests if r.method == method and r.path == path]


@pytest.fixture
def mock_api() -> Iterator[_Mock]:
    mock = _Mock()

    class _Handler(BaseHTTPRequestHandler):
        def _handle(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length).decode("utf-8") if length else ""
            mock.requests.append(
                _Recorded(
                    self.command, self.path, {k.lower(): v for k, v in self.headers.items()}, body
                )
            )
            status, payload, extra = mock.routes.get(
                (self.command, self.path), (404, {"detail": "Not Found"}, {})
            )
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            for key, value in extra.items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(raw)

        do_GET = _handle
        do_POST = _handle

        def log_message(self, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    mock.url = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        yield mock
    finally:
        server.shutdown()
        server.server_close()
    # Todo request pasó por el curl falso: si el script llamara a otro curl, el
    # chequeo de argv de _assert_no_leftovers pasaría con el log vacío.
    assert all(r.headers.get("x-ynara-test-curl") == "1" for r in mock.requests)


# Variables del operador que no pueden llegar al script: las de CI y credenciales, y
# las que cambian por dónde sale curl (proxies, .curlrc).
_SCRUBBED_ENV = {
    "ci",
    "environment",
    "ynara_token",
    "ynara_email",
    "ynara_password",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "curl_home",
}

# `curl` falso al frente del PATH: anota cada argumento en un log y le pasa todo al
# real. Así los tests ven el argv de curl, que es lo que mostraría `ps`. Cada
# invocación arranca con una línea marca, para separarlas en el log.
_CALL_MARK = "#ynara-test-curl-call"
_FAKE_CURL = f"""#!/usr/bin/env bash
printf '%s\\n' '{_CALL_MARK}' "$@" >>"$YNARA_TEST_CURL_LOG"
exec "$YNARA_TEST_REAL_CURL" "$@" --header "X-Ynara-Test-Curl: 1"
"""


def _env(*, url: str, tmp_path: Path, token: str | None) -> dict[str, str]:
    """El entorno del test: sin nada del operador, ``TMPDIR`` propio y el ``curl`` falso."""
    env = {k: v for k, v in os.environ.items() if k.lower() not in _SCRUBBED_ENV}
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    fake_curl = bin_dir / "curl"
    fake_curl.write_text(_FAKE_CURL, encoding="utf-8", newline="\n")
    fake_curl.chmod(0o755)
    (tmp_path / "tmp").mkdir(exist_ok=True)
    real_curl = shutil.which("curl")
    assert real_curl is not None
    env["PATH"] = f"{bin_dir}{os.pathsep}{env.get('PATH', '')}"
    env["YNARA_TEST_REAL_CURL"] = Path(real_curl).as_posix()
    env["YNARA_TEST_CURL_LOG"] = (tmp_path / "curl-argv.log").as_posix()
    env["YNARA_API_URL"] = url
    env["TMPDIR"] = (tmp_path / "tmp").as_posix()
    if token is not None:
        env["YNARA_TOKEN"] = token
    return env


def _curl_argv(tmp_path: Path) -> str:
    log = tmp_path / "curl-argv.log"
    return log.read_text(encoding="utf-8") if log.exists() else ""


def _curl_calls(tmp_path: Path) -> list[list[str]]:
    """El argv de cada invocación de curl, en orden."""
    calls: list[list[str]] = []
    for line in _curl_argv(tmp_path).splitlines():
        if line == _CALL_MARK:
            calls.append([])
        else:
            calls[-1].append(line)
    return calls


def _assert_no_leftovers(tmp_path: Path) -> None:
    """Lo que el script promete en cada corrida: el tmp privado se borra al salir y el
    token nunca va por argv (va por ``--header @archivo``)."""
    assert list((tmp_path / "tmp").glob("ynara-*")) == []
    argv = _curl_argv(tmp_path)
    # curl solo toma --disable si es el primer argumento, en cada invocación.
    assert all(call[:1] == ["--disable"] for call in _curl_calls(tmp_path))
    assert _TOKEN not in argv
    assert "Authorization" not in argv


def _run(
    script: str,
    *args: str,
    url: str,
    tmp_path: Path,
    token: str | None = _TOKEN,
    stdin: str = "",
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    env = _env(url=url, tmp_path=tmp_path, token=token)
    env.update(extra_env or {})
    assert _BASH is not None
    # Con un path absoluto (un driver del test), `/` devuelve ese path tal cual.
    path = _SCRIPTS / script
    # S603: input fijo, el bash del PATH + un script del repo (o un driver del test).
    proc = subprocess.run(  # noqa: S603
        [_BASH, path.as_posix(), *args],
        input=stdin,
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=60,
        check=False,
    )
    _assert_no_leftovers(tmp_path)
    return proc


def _output(proc: subprocess.CompletedProcess[str]) -> str:
    return proc.stdout + proc.stderr


def _me(mock: _Mock) -> None:
    mock.route(
        "GET",
        "/v1/auth/me",
        200,
        {"preferences": {"id": "no-es-el-id"}, "display_name": _SECRET, "id": _USER_ID},
    )


_COUNTS = {"semantic": 2, "episodic": 1, "procedural": 4, "total": 7}
_PREVIEW = "/v1/memory/wipe?dry_run=true"
_EXECUTE = "/v1/memory/wipe"


def _wipe_mock(mock: _Mock) -> None:
    _me(mock)
    mock.route("POST", _PREVIEW, 200, {**_COUNTS, "note": _SECRET})


# --- reset-memory.sh -------------------------------------------------------


def test_reset_dry_run_muestra_conteos_y_no_borra(mock_api: _Mock, tmp_path: Path) -> None:
    _wipe_mock(mock_api)

    proc = _run("reset-memory.sh", "--dry-run", url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 0, _output(proc)
    assert "semantic=2 episodic=1 procedural=4 (total=7)" in proc.stdout
    assert len(mock_api.calls("POST", _PREVIEW)) == 1
    assert mock_api.calls("POST", _EXECUTE) == []
    assert mock_api.calls("POST", _PREVIEW)[0].headers["authorization"] == f"Bearer {_TOKEN}"
    assert _SECRET not in _output(proc)


def test_reset_sin_terminal_y_sin_yes_corta_antes_de_la_api(
    mock_api: _Mock, tmp_path: Path
) -> None:
    _wipe_mock(mock_api)

    proc = _run("reset-memory.sh", url=mock_api.url, tmp_path=tmp_path, stdin="borrar\n")

    assert proc.returncode == 1
    assert "terminal interactiva" in proc.stderr
    assert mock_api.requests == []


def test_reset_yes_manda_los_expected_del_preview(mock_api: _Mock, tmp_path: Path) -> None:
    _wipe_mock(mock_api)
    mock_api.route("POST", _EXECUTE, 200, {**_COUNTS, "note": _SECRET})

    proc = _run("reset-memory.sh", "--yes", url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 0, _output(proc)
    [execute] = mock_api.calls("POST", _EXECUTE)
    confirm = MemoryWipeConfirm.model_validate_json(execute.body)
    assert (confirm.expected_semantic, confirm.expected_episodic, confirm.expected_procedural) == (
        2,
        1,
        4,
    )
    assert "borrado: semantic=2 episodic=1 procedural=4 (total=7)" in proc.stdout
    assert _SECRET not in _output(proc)


@pytest.mark.skipif(not hasattr(os, "openpty"), reason="hace falta una pty (POSIX)")
@pytest.mark.parametrize(
    ("answer", "executes"),
    [("borrar", 1), ("BORRAR", 0), ("borrar todo", 0), ("", 0)],
)
def test_reset_en_terminal_borra_solo_con_la_palabra_exacta(
    mock_api: _Mock, tmp_path: Path, answer: str, executes: int
) -> None:
    """Con stdin en una pty (``-t 0`` verdadero) el script pregunta y espera ``borrar``."""
    _wipe_mock(mock_api)
    mock_api.route("POST", _EXECUTE, 200, _COUNTS)
    master, slave = os.openpty()
    assert _BASH is not None
    try:
        # S603: input fijo, el bash del PATH + un script del repo.
        proc = subprocess.Popen(  # noqa: S603
            [_BASH, (_SCRIPTS / "reset-memory.sh").as_posix()],
            stdin=slave,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=_env(url=mock_api.url, tmp_path=tmp_path, token=_TOKEN),
        )
        os.close(slave)
        os.write(master, f"{answer}\n".encode())
        try:
            _, stderr = proc.communicate(timeout=60)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise
    finally:
        os.close(master)

    assert proc.returncode == (0 if executes else 1), stderr
    assert len(mock_api.calls("POST", _EXECUTE)) == executes
    _assert_no_leftovers(tmp_path)


def test_reset_409_no_reintenta(mock_api: _Mock, tmp_path: Path) -> None:
    _wipe_mock(mock_api)
    mock_api.route(
        "POST",
        _EXECUTE,
        409,
        {"detail": {"message": _SECRET, "semantic": 3, "episodic": 1, "procedural": 4}},
    )

    proc = _run("reset-memory.sh", "--yes", url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 1
    assert len(mock_api.calls("POST", _EXECUTE)) == 1
    assert "no se borró nada" in proc.stderr
    assert "semantic=3" in proc.stderr
    assert _SECRET not in _output(proc)


def test_reset_total_cero_no_ejecuta(mock_api: _Mock, tmp_path: Path) -> None:
    _me(mock_api)
    mock_api.route(
        "POST", _PREVIEW, 200, {"semantic": 0, "episodic": 0, "procedural": 0, "total": 0}
    )

    proc = _run("reset-memory.sh", "--yes", url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 0, _output(proc)
    assert mock_api.calls("POST", _EXECUTE) == []


@pytest.mark.parametrize(
    ("url", "message"),
    [
        ("https://api.example.invalid", "pasá --allow-remote"),
        ("https://localhost.example.invalid", "pasá --allow-remote"),
        ("https://127.0.0.1.example.invalid", "pasá --allow-remote"),
        ("https://localhost@example.invalid", "no es una URL válida"),
    ],
)
def test_reset_rechaza_una_api_que_no_es_local(url: str, message: str, tmp_path: Path) -> None:
    proc = _run("reset-memory.sh", "--dry-run", url=url, tmp_path=tmp_path)

    assert proc.returncode == 1
    assert message in proc.stderr


def test_reset_remoto_no_acepta_yes(tmp_path: Path) -> None:
    proc = _run(
        "reset-memory.sh",
        "--allow-remote",
        "--yes",
        url="https://api.example.invalid",
        tmp_path=tmp_path,
    )

    assert proc.returncode == 1
    assert "--yes no vale" in proc.stderr


def test_reset_con_environment_production_corta(mock_api: _Mock, tmp_path: Path) -> None:
    _wipe_mock(mock_api)

    proc = _run(
        "reset-memory.sh",
        "--yes",
        url=mock_api.url,
        tmp_path=tmp_path,
        extra_env={"ENVIRONMENT": "production"},
    )

    assert proc.returncode == 1
    assert "ENVIRONMENT=production" in proc.stderr
    assert mock_api.requests == []


def test_curl_no_usa_el_proxy_ni_el_curlrc_del_operador(mock_api: _Mock, tmp_path: Path) -> None:
    """Contra la API local, un proxy del entorno no recibe el token y el ``.curlrc`` no
    cambia nada: el proxy apunta a un puerto cerrado y el ``.curlrc`` suma un header."""
    _wipe_mock(mock_api)
    curl_home = tmp_path / "curl-home"
    curl_home.mkdir()
    for name in (".curlrc", "_curlrc"):
        (curl_home / name).write_text('header = "X-Desde-Curlrc: si"\n', encoding="utf-8")
    dead_proxy = "http://127.0.0.1:9"

    proc = _run(
        "reset-memory.sh",
        "--dry-run",
        url=mock_api.url,
        tmp_path=tmp_path,
        extra_env={
            "http_proxy": dead_proxy,
            "HTTP_PROXY": dead_proxy,
            "all_proxy": dead_proxy,
            "ALL_PROXY": dead_proxy,
            "CURL_HOME": curl_home.as_posix(),
            "HOME": curl_home.as_posix(),
        },
    )

    assert proc.returncode == 0, _output(proc)
    assert len(mock_api.calls("POST", _PREVIEW)) == 1
    assert all("x-desde-curlrc" not in r.headers for r in mock_api.requests)


@pytest.mark.parametrize("ci", ["true", "1", "yes"])
def test_reset_en_ci_corta(mock_api: _Mock, tmp_path: Path, ci: str) -> None:
    _wipe_mock(mock_api)

    proc = _run(
        "reset-memory.sh",
        "--yes",
        url=mock_api.url,
        tmp_path=tmp_path,
        extra_env={"CI": ci},
    )

    assert proc.returncode == 1
    assert "PROHIBIDO en CI" in proc.stderr
    assert mock_api.requests == []


# --- URL base (helper compartido) -------------------------------------------


@pytest.mark.parametrize(
    ("url", "noproxy"),
    [
        ("http://127.0.0.1:1", True),
        ("http://localhost:1", True),
        ("http://LOCALHOST:1", True),
        ("http://[::1]:1", True),
        ("https://api.example.invalid", False),
    ],
)
def test_noproxy_solo_contra_la_maquina_local(url: str, noproxy: bool, tmp_path: Path) -> None:
    """Un destino remoto va por https y puede necesitar el proxy del entorno; el
    local nunca. El curl de abajo no sale a la red: anota el argv y responde 200.
    """
    offline_curl = tmp_path / "offline-curl"
    offline_curl.write_text("#!/usr/bin/env bash\nprintf 200\n", encoding="utf-8", newline="\n")
    offline_curl.chmod(0o755)
    driver = tmp_path / "driver.sh"
    driver.write_text(
        "set -euo pipefail\n"
        f"source {shlex.quote((_SCRIPTS / 'lib' / 'ynara-api.sh').as_posix())}\n"
        "ynara_init test\n"
        "ynara_request GET /v1/health\n",
        encoding="utf-8",
        newline="\n",
    )

    proc = _run(
        driver.as_posix(),
        url=url,
        tmp_path=tmp_path,
        token=None,
        extra_env={"YNARA_TEST_REAL_CURL": offline_curl.as_posix()},
    )

    assert proc.returncode == 0, _output(proc)
    [call] = _curl_calls(tmp_path)
    assert call[0] == "--disable"
    if noproxy:
        assert call[call.index("--noproxy") + 1] == "*"
    else:
        assert "--noproxy" not in call


@pytest.mark.parametrize(
    ("url", "message"),
    [
        ("http://api.example.invalid", "https://"),
        ("http://127.0.0.1:1#@example.invalid", "? ni #"),
        ("http://127.0.0.1:1?x=1", "? ni #"),
        ("ftp://localhost", "http:// o https://"),
    ],
)
def test_url_base_invalida_corta_antes_de_la_api(url: str, message: str, tmp_path: Path) -> None:
    proc = _run("export-user-data.sh", url=url, tmp_path=tmp_path)

    assert proc.returncode == 1
    assert message in proc.stderr


def test_id_que_no_es_uuid_corta(mock_api: _Mock, tmp_path: Path) -> None:
    mock_api.route("GET", "/v1/auth/me", 200, {"id": "no-es-un-uuid"})

    proc = _run(
        "export-user-data.sh",
        "-o",
        (tmp_path / "x.json").as_posix(),
        url=mock_api.url,
        tmp_path=tmp_path,
    )

    assert proc.returncode == 1
    assert "forma de UUID" in proc.stderr
    assert not (tmp_path / "x.json").exists()


# --- export-user-data.sh ---------------------------------------------------


@pytest.mark.parametrize(
    ("args", "endpoint"),
    [([], "/v1/users/me/export"), (["--memory-only"], "/v1/memory/export")],
    ids=["cuenta", "solo-memoria"],
)
def test_export_guarda_lo_que_devuelve_la_api(
    mock_api: _Mock, tmp_path: Path, args: list[str], endpoint: str
) -> None:
    _me(mock_api)
    payload = {"version": 1, "content": _SECRET}
    mock_api.route("GET", endpoint, 200, payload)
    out = tmp_path / "export.json"

    proc = _run(
        "export-user-data.sh", *args, "-o", out.as_posix(), url=mock_api.url, tmp_path=tmp_path
    )

    assert proc.returncode == 0, _output(proc)
    assert [r.path for r in mock_api.requests] == ["/v1/auth/me", endpoint]
    assert json.loads(out.read_text(encoding="utf-8")) == payload
    assert _SECRET not in _output(proc)


@_posix_only
def test_export_crea_el_archivo_con_permisos_0600(mock_api: _Mock, tmp_path: Path) -> None:
    _me(mock_api)
    mock_api.route("GET", "/v1/users/me/export", 200, {"version": 1})
    out = tmp_path / "export.json"

    proc = _run("export-user-data.sh", "-o", out.as_posix(), url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 0, _output(proc)
    assert _mode(out) == 0o600


def test_export_sin_version_no_guarda_nada(mock_api: _Mock, tmp_path: Path) -> None:
    _me(mock_api)
    mock_api.route("GET", "/v1/users/me/export", 200, {"content": _SECRET})
    out = tmp_path / "export.json"

    proc = _run("export-user-data.sh", "-o", out.as_posix(), url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 1
    assert "falta version" in proc.stderr
    assert not out.exists()
    assert _SECRET not in _output(proc)


def test_export_no_pisa_sin_force(mock_api: _Mock, tmp_path: Path) -> None:
    _me(mock_api)
    mock_api.route("GET", "/v1/users/me/export", 200, {"version": 1})
    out = tmp_path / "export.json"
    out.write_text("previo", encoding="utf-8")

    proc = _run("export-user-data.sh", "-o", out.as_posix(), url=mock_api.url, tmp_path=tmp_path)

    assert proc.returncode == 1
    assert out.read_text(encoding="utf-8") == "previo"
    assert mock_api.calls("GET", "/v1/users/me/export") == []


def test_export_429_muestra_el_retry_after_sin_el_body(mock_api: _Mock, tmp_path: Path) -> None:
    _me(mock_api)
    mock_api.route(
        "GET", "/v1/users/me/export", 429, {"detail": _SECRET}, headers={"Retry-After": "3600"}
    )

    proc = _run(
        "export-user-data.sh",
        "-o",
        (tmp_path / "x.json").as_posix(),
        url=mock_api.url,
        tmp_path=tmp_path,
    )

    assert proc.returncode == 1
    assert "reintentá en 3600s" in proc.stderr
    assert _SECRET not in _output(proc)


def test_export_sin_autenticacion_corta(mock_api: _Mock, tmp_path: Path) -> None:
    proc = _run("export-user-data.sh", url=mock_api.url, tmp_path=tmp_path, token=None)

    assert proc.returncode == 1
    assert "falta autenticación" in proc.stderr
    assert mock_api.requests == []


# --- seed-db.sh ------------------------------------------------------------


def _seed_mock(mock: _Mock) -> None:
    mock.route("POST", "/v1/auth/register", 201, {"display_name": _SECRET, "id": _USER_ID})
    mock.route("POST", "/v1/auth/token", 200, {"access_token": _TOKEN, "token_type": "bearer"})
    mock.route("POST", "/v1/onboarding", 200, {"display_name": _SECRET})
    mock.route("POST", "/v1/events", 201, {"id": str(uuid.uuid4()), "title": _SECRET})
    mock.route("POST", "/v1/reminders", 201, {"id": str(uuid.uuid4()), "text": _SECRET})
    mock.route("POST", "/v1/tasks", 201, {"id": str(uuid.uuid4()), "title": _SECRET})


@pytest.mark.parametrize("with_memory", [False, True], ids=["sin-memoria", "con-memoria"])
def test_seed_manda_bodies_validos_y_no_muestra_la_contrasena(
    mock_api: _Mock, tmp_path: Path, with_memory: bool
) -> None:
    _seed_mock(mock_api)
    args = ["--with-memory"] if with_memory else []

    proc = _run("seed-db.sh", *args, url=mock_api.url, tmp_path=tmp_path, token=None)

    assert proc.returncode == 0, _output(proc)
    [register] = mock_api.calls("POST", "/v1/auth/register")
    registered = RegisterRequest.model_validate_json(register.body)
    LoginRequest.model_validate_json(mock_api.calls("POST", "/v1/auth/token")[0].body)
    [onboarding] = mock_api.calls("POST", "/v1/onboarding")
    intake = OnboardingIntake.model_validate_json(onboarding.body)
    assert (intake.about is not None) is with_memory
    events = mock_api.calls("POST", "/v1/events")
    reminders = mock_api.calls("POST", "/v1/reminders")
    assert len(events) == 3 and len(reminders) == 2
    for request in events:
        EventCreate.model_validate_json(request.body)
        assert request.headers["authorization"] == f"Bearer {_TOKEN}"
    for request in reminders:
        ReminderCreate.model_validate_json(request.body)
    tasks = [TaskCreate.model_validate_json(r.body) for r in mock_api.calls("POST", "/v1/tasks")]
    assert len(tasks) == 3
    # Siembra variedad para Hoy: uno importante con horario y modo, uno sin horario.
    assert any(t.priority is TaskPriority.ALTA and t.scheduled_at is not None for t in tasks)
    assert any(t.scheduled_at is None and t.mode is None for t in tasks)
    assert registered.email.endswith("@example.com")
    assert registered.password not in _output(proc)
    assert registered.password not in _curl_argv(tmp_path)
    assert _SECRET not in _output(proc)


def test_seed_guarda_las_credenciales_si_se_piden(mock_api: _Mock, tmp_path: Path) -> None:
    _seed_mock(mock_api)
    creds = tmp_path / "creds.txt"

    proc = _run(
        "seed-db.sh",
        "--credentials-file",
        creds.as_posix(),
        url=mock_api.url,
        tmp_path=tmp_path,
        token=None,
    )

    assert proc.returncode == 0, _output(proc)
    registered = RegisterRequest.model_validate_json(
        mock_api.calls("POST", "/v1/auth/register")[0].body
    )
    assert creds.read_text(encoding="utf-8") == (
        f"YNARA_EMAIL={registered.email}\nYNARA_PASSWORD={registered.password}\n"
    )
    assert registered.password not in _output(proc)
    assert registered.password not in _curl_argv(tmp_path)
    if os.name == "posix":
        assert _mode(creds) == 0o600


def test_seed_rechaza_una_api_que_no_es_local(tmp_path: Path) -> None:
    proc = _run("seed-db.sh", url="https://api.example.invalid", tmp_path=tmp_path, token=None)

    assert proc.returncode == 1
    assert "no es local" in proc.stderr
