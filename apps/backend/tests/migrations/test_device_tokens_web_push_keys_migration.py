"""Tests de la migración ``device_tokens_web_push_keys`` (ADR-042).

Tabla OPERATIVA (no sagrada): ``device_tokens``. Valida que:

- **Unit (sin DB)**: la revisión encadena al head previo (``7c1e4a9d2b36``) y su
  ``upgrade`` agrega las columnas ``p256dh`` y ``auth`` (parseo del source con ``ast``).
- **Integración** (``integration``): round-trip ``upgrade(head)`` / ``downgrade(prev)``
  en una DB EFÍMERA DEDICADA, verificando que las columnas aparecen (vía
  ``information_schema.columns``) tras el upgrade y desaparecen tras el downgrade.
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
_MIGRATION = _BACKEND / "alembic" / "versions" / "20261216_1200_device_tokens_web_push_keys.py"

_TABLE = "device_tokens"
_COLUMNS = ("p256dh", "auth")
_NEW_REVISION = "4e8a2c6f1d90"
_PREV_REVISION = "7c1e4a9d2b36"  # google_calendar_links_event_source (head previo)


# ---------------------------------------------------------------------------
# Unit (sin DB)
# ---------------------------------------------------------------------------


def test_migration_chains_to_previous_head() -> None:
    """La revisión encadena al head previo y trae upgrade/downgrade."""
    spec = importlib.util.spec_from_file_location(
        "_device_tokens_web_push_keys_migration", _MIGRATION
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == _NEW_REVISION
    assert module.down_revision == _PREV_REVISION
    assert callable(module.upgrade)
    assert callable(module.downgrade)


def test_upgrade_adds_the_subscription_keys() -> None:
    """El ``upgrade`` agrega ``p256dh`` y ``auth`` a ``device_tokens`` (``op.add_column``)."""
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


def test_upgrade_widens_the_token_to_2048() -> None:
    """El ``upgrade`` lleva ``device_tokens.token`` a ``String(2048)`` (endpoints de WNS)."""
    tree = ast.parse(_MIGRATION.read_text(encoding="utf-8"))
    body = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "upgrade")
    alters = [
        ast.unparse(node)
        for node in ast.walk(body)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "alter_column"
    ]
    assert len(alters) == 1
    assert "'token'" in alters[0]
    assert "type_=sa.String(length=2048)" in alters[0]


@pytest.mark.parametrize("function", ["upgrade", "downgrade"])
def test_sets_a_lock_timeout_before_the_alter(function: str) -> None:
    """``upgrade`` y ``downgrade`` arrancan con ``SET LOCAL lock_timeout``."""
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


async def _token_max_length(dsn: str) -> int:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        return await conn.fetchval(
            "select character_maximum_length from information_schema.columns "
            "where table_schema = 'public' and table_name = $1 and column_name = 'token'",
            _TABLE,
        )
    finally:
        await conn.close()


async def _seed_long_and_short_tokens(dsn: str) -> None:
    """Un usuario con un token de 600 caracteres (WNS) y otro corto (mobile)."""
    conn = await asyncpg.connect(dsn=dsn)
    try:
        user_id = await conn.fetchval(
            "insert into users (is_ephemeral, onboarding_completed, retention_sensitive_days) "
            "values (true, false, 180) returning id"
        )
        await conn.execute(
            "insert into device_tokens (user_id, platform, token) values "
            "($1, 'web', $2), ($1, 'ios', 'token-corto')",
            user_id,
            "https://wns2-par02p.notify.windows.com/w/?token=" + "a" * 560,
        )
    finally:
        await conn.close()


async def _tokens(dsn: str) -> list[str]:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        return [row["token"] for row in await conn.fetch("select token from device_tokens")]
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


_ROUNDTRIP_DB = "ynara_device_tokens_web_push_keys_roundtrip"


@pytest.mark.integration
def test_upgrade_downgrade_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    """upgrade(head) agrega las columnas; downgrade(prev) las revierte."""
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
                f"device_tokens.{column} debería existir tras upgrade head"
            )
        assert asyncio.run(_token_max_length(ephemeral_dsn)) == 2048
        asyncio.run(_seed_long_and_short_tokens(ephemeral_dsn))

        command.downgrade(cfg, _PREV_REVISION)
        for column in _COLUMNS:
            assert not asyncio.run(_column_present(ephemeral_dsn, _TABLE, column)), (
                f"el downgrade no borró device_tokens.{column}"
            )
        assert asyncio.run(_token_max_length(ephemeral_dsn)) == 512
        # Con pérdida: el token de más de 512 no entra en la columna vieja y se borra.
        assert asyncio.run(_tokens(ephemeral_dsn)) == ["token-corto"]
    finally:
        asyncio.run(_drop_db(maintenance_dsn, _ROUNDTRIP_DB))
