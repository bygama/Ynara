"""Tests de la migración ``llm_usage_daily_table`` (tope diario del chat).

Tabla OPERATIVA (no sagrada): ``llm_usage_daily``. Mismo patrón que
``test_device_tokens_migration.py``:

- **Unit (sin DB)**: la revisión encadena al head previo (``c4e8a1f2b9d3``) y declara la
  tabla (parseo del source con ``ast``).
- **Integración** (``integration``): roundtrip ``upgrade(head)`` / ``downgrade(<prev>)``
  en una DB EFÍMERA DEDICADA, verificando que la tabla se crea y se borra.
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
_MIGRATION = _BACKEND / "alembic" / "versions" / "20261130_1300_llm_usage_daily_table.py"

_TABLE = "llm_usage_daily"
_NEW_REVISION = "3c8e51d0a7b2"
_PREV_REVISION = "c4e8a1f2b9d3"  # invite_codes_table (head previo)


def test_migration_chains_to_previous_head() -> None:
    """Unit (sin DB): la revisión encadena al head previo y trae upgrade/downgrade."""
    spec = importlib.util.spec_from_file_location("_llm_usage_daily_migration", _MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == _NEW_REVISION
    assert module.down_revision == _PREV_REVISION
    assert callable(module.upgrade)
    assert callable(module.downgrade)


def test_migration_declares_the_table() -> None:
    """Unit (sin DB): el upgrade crea ``llm_usage_daily`` y no toca otras tablas."""
    tree = ast.parse(_MIGRATION.read_text(encoding="utf-8"))
    created: set[str] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            continue
        if node.func.attr == "create_table" and node.args:
            first = node.args[0]
            if isinstance(first, ast.Constant) and isinstance(first.value, str):
                created.add(first.value)
        assert node.func.attr not in {"add_column", "alter_column", "drop_column"}
    assert created == {_TABLE}


def _test_db_dsn() -> str:
    raw = os.environ.get("TEST_DATABASE_URL", "")
    return raw.replace("+asyncpg", "") if raw else ""


def _alembic_cfg() -> Config:
    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "alembic"))
    return cfg


async def _table_present(dsn: str) -> bool:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        count = await conn.fetchval(
            "select count(*) from pg_tables where schemaname = 'public' and tablename = $1",
            _TABLE,
        )
        return bool(count)
    finally:
        await conn.close()


_ROUNDTRIP_DB = "ynara_llm_usage_daily_roundtrip"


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


@pytest.mark.integration
def test_upgrade_downgrade_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    """Integración: upgrade(head) crea la tabla; downgrade(prev) la borra."""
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
        assert asyncio.run(_table_present(ephemeral_dsn)), "llm_usage_daily no quedó creada"

        command.downgrade(cfg, _PREV_REVISION)
        assert not asyncio.run(_table_present(ephemeral_dsn)), "el downgrade no la borró"

        command.upgrade(cfg, "head")
        assert asyncio.run(_table_present(ephemeral_dsn)), "no se recreó tras re-upgrade"
    finally:
        asyncio.run(_drop_db(maintenance_dsn, _ROUNDTRIP_DB))
