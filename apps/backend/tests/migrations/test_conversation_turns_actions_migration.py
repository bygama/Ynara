"""Tests de la migración ``conversation_turns_actions``.

Tabla OPERATIVA (no sagrada): ``conversation_turns``. Valida que:

- **Unit (sin DB)**: la revisión encadena al head previo (``9d2f6b1e8a47``) y su
  ``upgrade`` agrega la columna ``actions`` (parseo del source con ``ast``).
- **Integración** (``integration``): round-trip ``upgrade(head)`` / ``downgrade(prev)``
  en una DB EFÍMERA DEDICADA, verificando que la columna aparece (vía
  ``information_schema.columns``) tras el upgrade y desaparece tras el downgrade.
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
_MIGRATION = _BACKEND / "alembic" / "versions" / "20261208_1200_conversation_turns_actions.py"

_TABLE = "conversation_turns"
_COLUMNS = ("actions",)
_NEW_REVISION = "578dd95153b7"
_PREV_REVISION = "9d2f6b1e8a47"  # users_google_sub_session_epoch (head previo)


# ---------------------------------------------------------------------------
# Unit (sin DB)
# ---------------------------------------------------------------------------


def test_migration_chains_to_previous_head() -> None:
    """La revisión encadena al head previo y trae upgrade/downgrade."""
    spec = importlib.util.spec_from_file_location(
        "_conversation_turns_actions_migration", _MIGRATION
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == _NEW_REVISION
    assert module.down_revision == _PREV_REVISION
    assert callable(module.upgrade)
    assert callable(module.downgrade)


def test_upgrade_adds_actions() -> None:
    """El ``upgrade`` agrega ``actions`` a ``conversation_turns`` (``op.add_column``)."""
    tree = ast.parse(_MIGRATION.read_text(encoding="utf-8"))
    added: set[tuple[str, str]] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            continue
        if node.func.attr == "add_column" and len(node.args) >= 2:
            table = node.args[0]
            col = node.args[1]
            if (
                isinstance(table, ast.Constant)
                and isinstance(col, ast.Call)
                and col.args
                and isinstance(col.args[0], ast.Constant)
            ):
                added.add((table.value, col.args[0].value))
    for column in _COLUMNS:
        assert (_TABLE, column) in added


@pytest.mark.parametrize("function", ["upgrade", "downgrade"])
def test_sets_a_lock_timeout_before_the_alter(function: str) -> None:
    """``upgrade`` y ``downgrade`` arrancan con ``SET LOCAL lock_timeout``: no encolan turnos."""
    tree = ast.parse(_MIGRATION.read_text(encoding="utf-8"))
    body = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == function)
    first = body.body[0]
    assert isinstance(first, ast.Expr) and isinstance(first.value, ast.Call)
    assert ast.unparse(first.value) == "op.execute(\"SET LOCAL lock_timeout = '5s'\")"


# ---------------------------------------------------------------------------
# Integración (DB efímera dedicada)
# ---------------------------------------------------------------------------


def _test_db_dsn() -> str:
    raw = os.environ.get("TEST_DATABASE_URL", "")
    return raw.replace("+asyncpg", "") if raw else ""


def _alembic_cfg() -> Config:
    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "alembic"))
    return cfg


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


async def _column_present(dsn: str, table: str, column: str) -> bool:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        count = await conn.fetchval(
            "select count(*) from information_schema.columns "
            "where table_schema = 'public' and table_name = $1 and column_name = $2",
            table,
            column,
        )
        return bool(count)
    finally:
        await conn.close()


_ROUNDTRIP_DB = "ynara_conversation_turns_actions_roundtrip"


@pytest.mark.integration
def test_upgrade_downgrade_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    """upgrade(head) agrega la columna; downgrade(prev) la revierte."""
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
        for column in _COLUMNS:
            assert asyncio.run(_column_present(ephemeral_dsn, _TABLE, column)), (
                f"conversation_turns.{column} debería existir tras upgrade head"
            )

        command.downgrade(cfg, _PREV_REVISION)
        for column in _COLUMNS:
            assert not asyncio.run(_column_present(ephemeral_dsn, _TABLE, column)), (
                f"el downgrade no borró conversation_turns.{column}"
            )
    finally:
        asyncio.run(_drop_db(maintenance_dsn, _ROUNDTRIP_DB))
