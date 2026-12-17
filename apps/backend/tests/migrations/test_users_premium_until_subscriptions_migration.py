"""Tests de la migración ``users_premium_until_subscriptions`` (ADR-043).

Tablas OPERATIVAS (no sagradas). Unit (sin DB): encadena al head previo y arranca con
``lock_timeout``. Integración: round-trip ``upgrade(head)`` / ``downgrade(prev)`` en una DB
EFÍMERA, con la columna, la tabla, el único de ``provider_id`` y los dos enums.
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
_MIGRATION = (
    _BACKEND / "alembic" / "versions" / "20261216_1300_users_premium_until_subscriptions.py"
)
_NEW_REVISION = "9b3f5d2a7c41"
_PREV_REVISION = "4e8a2c6f1d90"  # device_tokens_web_push_keys (head previo)


def test_migration_chains_to_previous_head() -> None:
    spec = importlib.util.spec_from_file_location("_premium_subscriptions_migration", _MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == _NEW_REVISION
    assert module.down_revision == _PREV_REVISION


@pytest.mark.parametrize("function", ["upgrade", "downgrade"])
def test_sets_a_lock_timeout_first(function: str) -> None:
    tree = ast.parse(_MIGRATION.read_text(encoding="utf-8"))
    body = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == function)
    first = body.body[0]
    assert isinstance(first, ast.Expr) and isinstance(first.value, ast.Call)
    assert ast.unparse(first.value) == "op.execute(\"SET LOCAL lock_timeout = '5s'\")"


def _test_db_dsn() -> str:
    raw = os.environ.get("TEST_DATABASE_URL", "")
    return raw.replace("+asyncpg", "") if raw else ""


def _swap_database(dsn: str, dbname: str) -> str:
    return urlunsplit(urlsplit(dsn)._replace(path=f"/{dbname}"))


async def _admin(dsn: str, name: str, *, create: bool) -> None:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        await conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        if create:
            await conn.execute(f'CREATE DATABASE "{name}"')
    finally:
        await conn.close()


async def _scalar(dsn: str, query: str) -> object:
    conn = await asyncpg.connect(dsn=dsn)
    try:
        return await conn.fetchval(query)
    finally:
        await conn.close()


_ROUNDTRIP_DB = "ynara_premium_subscriptions_roundtrip"


@pytest.mark.integration
def test_upgrade_downgrade_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    base_dsn = _test_db_dsn()
    if not base_dsn:
        pytest.skip("TEST_DATABASE_URL no seteada (DB de tests dedicada, NO prod)")
    maintenance_dsn = _swap_database(base_dsn, "postgres")
    ephemeral_dsn = _swap_database(base_dsn, _ROUNDTRIP_DB)
    asyncio.run(_admin(maintenance_dsn, _ROUNDTRIP_DB, create=True))
    monkeypatch.setenv("TEST_DATABASE_URL", ephemeral_dsn)
    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "alembic"))
    premium_column = (
        "select count(*) from information_schema.columns where table_name = 'users' "
        "and column_name = 'premium_until'"
    )
    enums = (
        "select count(*) from pg_type where typname in "
        "('subscription_provider_enum', 'subscription_status_enum')"
    )
    try:
        command.upgrade(cfg, "head")
        assert asyncio.run(_scalar(ephemeral_dsn, "select to_regclass('subscriptions')"))
        assert asyncio.run(_scalar(ephemeral_dsn, premium_column)) == 1
        assert asyncio.run(_scalar(ephemeral_dsn, enums)) == 2
        indexdef = asyncio.run(
            _scalar(
                ephemeral_dsn,
                "select indexdef from pg_indexes where indexname = 'uq_subscriptions_provider_id'",
            )
        )
        assert "UNIQUE" in str(indexdef)

        command.downgrade(cfg, _PREV_REVISION)
        assert not asyncio.run(_scalar(ephemeral_dsn, "select to_regclass('subscriptions')"))
        assert asyncio.run(_scalar(ephemeral_dsn, premium_column)) == 0
        assert asyncio.run(_scalar(ephemeral_dsn, enums)) == 0
    finally:
        asyncio.run(_admin(maintenance_dsn, _ROUNDTRIP_DB, create=False))
