"""Tests de la migración ``reminders_recurrence``: columnas, FK e índice (ADR-042 D4b)."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_MIGRATION = (
    Path(__file__).resolve().parents[2]
    / "alembic"
    / "versions"
    / "20261219_1200_reminders_recurrence.py"
)


def test_migration_chains_to_previous_head() -> None:
    spec = importlib.util.spec_from_file_location("_reminders_recurrence", _MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (module.revision, module.down_revision) == ("5d2c8b7e4f13", "9b3f5d2a7c41")


@pytest.mark.integration
async def test_the_schema_has_nullable_columns_and_a_cascade(db_session: AsyncSession) -> None:
    columns = await db_session.execute(
        text(
            "select column_name, is_nullable from information_schema.columns "
            "where table_name = 'reminders' "
            "and column_name in ('recurrence', 'recurrence_start', 'series_id')"
        )
    )
    assert {tuple(row) for row in columns} == {
        ("recurrence", "YES"),
        ("recurrence_start", "YES"),
        ("series_id", "YES"),
    }
    on_delete = await db_session.scalar(
        text(
            "select confdeltype from pg_constraint where conname='fk_reminders_series_id_reminders'"
        )
    )
    assert on_delete in ("c", b"c")
