"""Tests de la migración ``tasks_position``: el orden a mano de los pendientes."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

_MIGRATION = (
    Path(__file__).resolve().parents[2] / "alembic" / "versions" / "20261229_1300_tasks_position.py"
)


def test_migration_chains_to_previous_head() -> None:
    spec = importlib.util.spec_from_file_location("_tasks_position", _MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (module.revision, module.down_revision) == ("c81f5a2d6e47", "a4c7e1f93b26")


@pytest.mark.integration
async def test_the_schema_has_the_nullable_columns(db_session: AsyncSession) -> None:
    columns = await db_session.execute(
        text(
            "select column_name, data_type, is_nullable from information_schema.columns "
            "where table_name = 'tasks' and column_name in ('position')"
        )
    )
    assert {tuple(row) for row in columns} == {
        ("position", "integer", "YES"),
    }
