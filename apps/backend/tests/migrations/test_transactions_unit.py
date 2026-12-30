"""Cada migración corre en su propia transacción (``alembic/env.py``), sin DB (UNIT)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

_BACKEND = Path(__file__).parents[2]


def test_each_migration_releases_its_locks_before_the_next() -> None:
    """En una sola transacción, el lock de ``tasks`` duraba hasta la última migración."""
    env = {**os.environ, "PYTHONUTF8": "1"}
    sql = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "5d2c8b7e4f13:e39b7d4c1a58", "--sql"],
        cwd=_BACKEND,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    ).stdout
    blocks = [block.split("COMMIT;")[0] for block in sql.split("BEGIN;")[1:]]
    assert len(blocks) == 3
    assert all(block.count("-- Running upgrade") == 1 for block in blocks)
