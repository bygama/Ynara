"""Contratos mínimos sobre la imagen de producción del backend.

Cubren ``infra/docker/Dockerfile.backend``, la versión de uv y el chequeo del
lock en los workflows de CI y el tag de imagen en
``infra/docker/docker-compose.yml``. Son chequeos de texto: no construyen la
imagen ni levantan el compose.
"""

from __future__ import annotations

import re
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[4]
_DOCKERFILE = _REPO_ROOT / "infra" / "docker" / "Dockerfile.backend"
_COMPOSE_FILE = _REPO_ROOT / "infra" / "docker" / "docker-compose.yml"
_CI_WORKFLOW = _REPO_ROOT / ".github" / "workflows" / "ci.yml"
_CI_WORKFLOWS = (
    _CI_WORKFLOW,
    _REPO_ROOT / ".github" / "workflows" / "ci-docs-catalog.yml",
)

_UV_IMAGE_RE = re.compile(r"^FROM ghcr\.io/astral-sh/uv:(\S+) AS uv$", re.MULTILINE)
_VERSION_INPUT_RE = re.compile(r'^\s+version: "([^"]+)"$')
_EXACT_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _setup_uv_versions(workflow: str) -> list[str | None]:
    """El input ``version`` de cada paso ``astral-sh/setup-uv`` (``None`` si falta).

    Mira solo las líneas del paso: otra action con un input ``version`` no cuenta.
    Sirve con ``uses`` en la línea del ``-`` o debajo de un ``- name:``: el paso
    sigue mientras las líneas estén en la columna de sus claves o más adentro.
    """
    lines = workflow.splitlines()
    versions: list[str | None] = []
    for index, line in enumerate(lines):
        if "astral-sh/setup-uv@" not in line:
            continue
        key_column = len(line) - len(line.lstrip(" -"))
        found: str | None = None
        for following in lines[index + 1 :]:
            indent = len(following) - len(following.lstrip())
            if following.strip() and indent < key_column:
                break
            match = _VERSION_INPUT_RE.match(following)
            if match:
                found = match.group(1)
        versions.append(found)
    return versions


def _dockerfile_uv_version() -> str:
    match = _UV_IMAGE_RE.search(_read(_DOCKERFILE))
    assert match is not None, "el Dockerfile tiene que copiar uv de la imagen oficial con tag"
    return match.group(1)


def test_dockerfile_syncs_only_from_lockfile() -> None:
    """``uv sync`` usa solo el lock y falla si quedó desactualizado: sin fallback."""
    content = _read(_DOCKERFILE)
    sync_lines = [line for line in content.splitlines() if "uv sync" in line and "RUN" in line]
    assert sync_lines == ["RUN uv sync --locked --no-dev --no-cache"]


def test_dockerfile_copies_lockfile_without_glob() -> None:
    """Sin glob, un ``uv.lock`` faltante corta el build en el COPY."""
    content = _read(_DOCKERFILE)
    assert "COPY apps/backend/pyproject.toml apps/backend/uv.lock ./" in content
    assert "uv.lock*" not in content


def test_dockerfile_pins_uv_without_install_script() -> None:
    """uv sale de una imagen con versión exacta, no del script sin versión."""
    assert _EXACT_VERSION_RE.match(_dockerfile_uv_version())
    assert "astral.sh/uv/install.sh" not in _read(_DOCKERFILE)


def test_dockerfile_takes_uv_only_from_the_pinned_stage() -> None:
    """Ni un ``COPY --from`` con otra imagen (``uv:latest``) ni uv por pip."""
    content = _read(_DOCKERFILE)
    assert re.findall(r"^COPY --from=(\S+)", content, re.MULTILINE) == ["uv"]
    assert re.search(r"\bpip3?\s+install\b", content) is None


def test_dockerfile_runs_as_non_root_user() -> None:
    """El último ``USER`` del Dockerfile no es root."""
    users = re.findall(r"^USER (\S+)$", _read(_DOCKERFILE), re.MULTILINE)
    assert users, "falta USER en el Dockerfile"
    assert users[-1] not in {"root", "0"}


def test_ci_pins_same_uv_version_as_dockerfile() -> None:
    """CI y la imagen instalan dependencias con la misma versión de uv."""
    expected = _dockerfile_uv_version()
    for workflow in _CI_WORKFLOWS:
        versions = _setup_uv_versions(_read(workflow))
        assert versions, workflow.name
        assert versions == [expected] * len(versions), workflow.name


def test_ci_checks_lockfile_is_up_to_date() -> None:
    """``ci.yml`` avisa en el PR si ``uv.lock`` quedó desactualizado."""
    assert re.search(r"^\s+run: uv lock --check$", _read(_CI_WORKFLOW), re.MULTILINE)


def test_setup_uv_versions_reads_only_the_setup_uv_step() -> None:
    workflow = (
        "    steps:\n"
        "      - uses: astral-sh/setup-uv@v3\n"
        "        with:\n"
        '          version: "1.2.3"\n'
        "      - uses: otra/action@v1\n"
        "        with:\n"
        '          version: "9.9.9"\n'
        "      - uses: astral-sh/setup-uv@v3\n"
        "        with:\n"
        "          enable-cache: true\n"
    )

    assert _setup_uv_versions(workflow) == ["1.2.3", None]


def test_setup_uv_versions_reads_a_step_with_name_first() -> None:
    workflow = (
        "    steps:\n"
        "      - name: Instalar uv\n"
        "        uses: astral-sh/setup-uv@v3\n"
        "        with:\n"
        '          version: "1.2.3"\n'
        "      - name: Otro paso\n"
        "        uses: otra/action@v1\n"
        "        with:\n"
        '          version: "9.9.9"\n'
    )

    assert _setup_uv_versions(workflow) == ["1.2.3"]


def test_compose_backend_services_take_image_tag_from_env() -> None:
    """api, worker y beat se despliegan con el tag de ``BACKEND_IMAGE_TAG``."""
    content = _read(_COMPOSE_FILE)
    images = re.findall(r"^\s+image: \$\{DOCKER_REGISTRY\}/ynara-backend:(\S+)$", content, re.M)
    assert images == ["${BACKEND_IMAGE_TAG:-latest}"] * 3
