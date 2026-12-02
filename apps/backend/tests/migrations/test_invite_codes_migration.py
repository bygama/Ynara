"""Tests de la migración ``invite_codes_table`` (registro por invitación).

Tabla OPERATIVA (no sagrada): ``invite_codes``. Mismo patrón que
``test_device_tokens_migration.py``:

- **Unit (sin DB)**: la revisión encadena al head previo (``6a5be12eb0fd``) y declara la
  tabla con sus tres CHECK (parseo del source con ``ast``).
- **Integración** (``integration``): roundtrip ``upgrade(head)`` / ``downgrade(<prev>)``
  en una DB EFÍMERA DEDICADA, verificando que la tabla se crea, que el CHECK del cupo
  frena un ``uses > max_uses`` y que el downgrade la borra.
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import os
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest
from alembic.config import Config

from alembic import command

_BACKEND = Path(__file__).resolve().parents[2]
_MIGRATION = _BACKEND / "alembic" / "versions" / "20261130_1200_invite_codes_table.py"

_TABLE = "invite_codes"
_NEW_REVISION = "c4e8a1f2b9d3"
_PREV_REVISION = "6a5be12eb0fd"  # audit_log_origin_model_id (head previo)
_CHECKS = {
    "ck_invite_codes_max_uses_positive",
    "ck_invite_codes_uses_non_negative",
    "ck_invite_codes_uses_within_max",
}


def test_migration_chains_to_previous_head() -> None:
    """Unit (sin DB): la revisión encadena al head previo y trae upgrade/downgrade."""
    spec = importlib.util.spec_from_file_location("_invite_codes_migration", _MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == _NEW_REVISION
    assert module.down_revision == _PREV_REVISION
    assert callable(module.upgrade)
    assert callable(module.downgrade)


def test_migration_declares_table_and_checks() -> None:
    """Unit (sin DB): el upgrade crea ``invite_codes`` con los tres CHECK del cupo."""
    tree = ast.parse(_MIGRATION.read_text(encoding="utf-8"))
    tables: set[str] = set()
    checks: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            continue
        if node.func.attr == "create_table" and node.args:
            first = node.args[0]
            if isinstance(first, ast.Constant) and isinstance(first.value, str):
                tables.add(first.value)
        elif node.func.attr == "f" and node.args:
            first = node.args[0]
            if isinstance(first, ast.Constant) and str(first.value).startswith("ck_"):
                checks.add(first.value)
    assert _TABLE in tables
    assert checks == _CHECKS


def _test_db_dsn() -> str:
    raw = os.environ.get("TEST_DATABASE_URL", "")
    return raw.replace("+asyncpg", "") if raw else ""


def _alembic_cfg() -> Config:
    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "alembic"))
    return cfg


_ROUNDTRIP_DB = "ynara_invite_codes_roundtrip"


def _swap_database(dsn: str, dbname: str) -> str:
    return urlunsplit(urlsplit(dsn)._replace(path=f"/{dbname}"))


async def _create_db(maintenance_dsn: str, name: str) -> None:
    conn = await asyncpg.connect(dsn=maintenance_dsn)
    try:
        await conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        await conn.execute(f'CREATE DATABASE "{name}"')
    finally:
        await conn.close()


async def _drop_db(maintenance_dsn: str, name: str) -> None:
    conn = await asyncpg.connect(dsn=maintenance_dsn)
    try:
        await conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    finally:
        await conn.close()


async def _table_present(dsn: str) -> bool:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        found = await conn.fetchval(
            "select count(*) from pg_tables where schemaname = 'public' and tablename = $1",
            _TABLE,
        )
        return bool(found)
    finally:
        await conn.close()


async def _over_quota_rejected(dsn: str) -> bool:
    """True si el CHECK ``uses <= max_uses`` rechaza un uso de más."""
    conn = await asyncpg.connect(dsn=dsn)
    try:
        await conn.execute("insert into invite_codes (code, max_uses, uses) values ('CHK-1', 1, 1)")
        try:
            await conn.execute("update invite_codes set uses = uses + 1 where code = 'CHK-1'")
        except asyncpg.CheckViolationError:
            return True
        return False
    finally:
        await conn.close()


@pytest.mark.integration
def test_upgrade_downgrade_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    """Integración: upgrade(head) crea la tabla con su CHECK; downgrade(prev) la borra."""
    base_dsn = _test_db_dsn()
    if not base_dsn:
        pytest.skip("TEST_DATABASE_URL no seteada (DB de tests dedicada, NO prod)")

    maintenance_dsn = _swap_database(base_dsn, "postgres")
    ephemeral_dsn = _swap_database(base_dsn, _ROUNDTRIP_DB)

    asyncio.run(_create_db(maintenance_dsn, _ROUNDTRIP_DB))
    monkeypatch.setenv("TEST_DATABASE_URL", ephemeral_dsn)
    cfg = _alembic_cfg()
    try:
        command.upgrade(cfg, "head")
        assert asyncio.run(_table_present(ephemeral_dsn)), "invite_codes no quedó creada"
        assert asyncio.run(_over_quota_rejected(ephemeral_dsn)), "el CHECK del cupo no frenó"

        command.downgrade(cfg, _PREV_REVISION)
        assert not asyncio.run(_table_present(ephemeral_dsn)), "el downgrade no borró la tabla"
    finally:
        asyncio.run(_drop_db(maintenance_dsn, _ROUNDTRIP_DB))
