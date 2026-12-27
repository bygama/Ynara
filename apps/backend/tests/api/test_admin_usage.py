"""``GET /v1/admin/usage``: el costo, el mes en curso y el plan, sin base.

Las filas las da un ``LlmUsageStore.daily`` de reemplazo: acá se prueba lo que arma el
endpoint (y que la respuesta valida contra el schema estricto). La consulta real, con el
join a ``users``, va en ``tests/services/test_usage_store.py`` y
``tests/api/test_chat_usage.py`` (integración).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy import Select
from sqlalchemy.dialects import postgresql

from app.api.v1.admin.metrics import _usage_out
from app.core.config import get_settings
from app.core.constants import LLM_MONTHLY_BUDGET_USD
from app.core.deps import get_current_admin, get_db
from app.core.security import create_access_token
from app.llm.pricing import MODEL_PRICES, cost_micros
from app.main import app
from app.schemas.admin import AdminUsageOut
from app.services.plans import Plan
from app.services.usage import (
    DailyUsageRow,
    LlmUsageStore,
    month_start,
    unknown_call_tokens,
    usage_day,
)

_SONNET = "claude-sonnet-5-5"
_USER = uuid.UUID("11111111-1111-4111-8111-111111111111")
# Mediodía del 10/12 en Buenos Aires.
_NOW = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)


def _row(
    day: date,
    *,
    model: str = _SONNET,
    tokens: int = 1000,
    calls: int = 1,
    unknown_calls: int = 0,
    cost: int = 2000,
    premium_until: datetime | None = None,
) -> DailyUsageRow:
    return DailyUsageRow(
        day=day,
        user_id=_USER,
        model=model,
        prompt_tokens=tokens,
        completion_tokens=0,
        calls=calls,
        unknown_calls=unknown_calls,
        cost_micros=cost,
        premium_until=premium_until,
    )


def _out(rows: list[DailyUsageRow], *, now: datetime = _NOW, days: int = 7) -> AdminUsageOut:
    return _usage_out(rows, now=now, days=days, settings=get_settings())


# ---------- el mes en curso ----------


@pytest.mark.parametrize(
    ("now", "start"),
    [
        # 02:59 UTC del 1/12: en Buenos Aires todavía es 30/11.
        (datetime(2026, 12, 1, 2, 59, tzinfo=UTC), date(2026, 11, 1)),
        (datetime(2026, 12, 1, 3, 0, tzinfo=UTC), date(2026, 12, 1)),
        # El cambio de año, con el mismo corrimiento.
        (datetime(2027, 1, 1, 2, 59, tzinfo=UTC), date(2026, 12, 1)),
        (datetime(2027, 1, 1, 3, 0, tzinfo=UTC), date(2027, 1, 1)),
    ],
)
def test_the_month_starts_in_the_app_timezone(now: datetime, start: date) -> None:
    assert month_start(usage_day(now)) == start
    assert _out([], now=now).month.start == start


def test_month_does_not_depend_on_days() -> None:
    rows = [
        _row(date(2026, 12, 10), cost=100),
        _row(date(2026, 12, 1), cost=20),
        _row(date(2026, 11, 30), cost=5),
    ]
    one, week, month = (_out(rows, days=days) for days in (1, 7, 30))

    assert {out.month.cost_micros for out in (one, week, month)} == {120}
    assert [len(out.rows) for out in (one, week, month)] == [1, 1, 3]
    assert (week.since, week.today) == (date(2026, 12, 4), date(2026, 12, 10))
    assert week.monthly_budget_usd == LLM_MONTHLY_BUDGET_USD == 100.0


# ---------- lo que el costo guardado no incluye ----------


def test_unknown_calls_are_estimated_apart_with_the_limit_criterion() -> None:
    out = _out([_row(date(2026, 12, 10), calls=3, unknown_calls=2, cost=2000)])

    expected = cost_micros(
        MODEL_PRICES[_SONNET], prompt_tokens=2 * unknown_call_tokens(), completion_tokens=0
    )
    [row] = out.rows
    assert (row.cost_micros, row.estimated_calls, row.estimated_cost_micros) == (2000, 2, expected)
    assert row.uncosted_calls == 0
    assert (out.month.cost_micros, out.month.estimated_calls) == (2000, 2)
    assert out.month.estimated_cost_micros == expected


def test_a_model_without_price_is_uncosted_not_free() -> None:
    out = _out([_row(date(2026, 12, 10), model="org/a", calls=4, unknown_calls=1, cost=0)])

    [row] = out.rows
    assert row.model_priced is False
    assert (row.cost_micros, row.estimated_calls, row.uncosted_calls) == (0, 0, 4)
    assert out.month.uncosted_calls == 4


def test_a_row_from_before_the_cost_was_saved_is_uncosted() -> None:
    """La migración del costo no lo calculó para atrás: tokens con costo 0."""
    out = _out([_row(date(2026, 12, 5), calls=5, unknown_calls=1, cost=0)])

    [row] = out.rows
    assert row.model_priced is True
    assert (row.estimated_calls, row.uncosted_calls) == (1, 4)


def test_only_unknown_calls_are_not_uncosted() -> None:
    [row] = _out([_row(date(2026, 12, 10), tokens=0, calls=2, unknown_calls=2, cost=0)]).rows
    assert (row.estimated_calls, row.uncosted_calls) == (2, 0)


# ---------- el plan ----------


@pytest.mark.parametrize(
    ("premium_until", "plan"),
    [
        (None, Plan.FREE),
        (_NOW - timedelta(seconds=1), Plan.FREE),
        (_NOW, Plan.FREE),
        (_NOW + timedelta(days=1), Plan.PREMIUM),
    ],
)
def test_plan_is_the_one_of_today(premium_until: datetime | None, plan: Plan) -> None:
    """Vencido es gratuito también en los días en que era Premium."""
    [row] = _out([_row(date(2026, 12, 5), premium_until=premium_until)]).rows
    assert row.plan is plan


# ---------- el endpoint ----------


class _FakeSession:
    """Una sesión sin base: solo el ``get`` del gate de admin."""

    def __init__(self, *, is_admin: bool) -> None:
        self._user = SimpleNamespace(is_admin=is_admin)

    async def get(self, _model: object, _id: object) -> SimpleNamespace:
        return self._user


@pytest.fixture
def client() -> Iterator[httpx.AsyncClient]:
    async def _db() -> AsyncIterator[_FakeSession]:
        yield _FakeSession(is_admin=False)

    app.dependency_overrides[get_db] = _db
    try:
        yield httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
    finally:
        app.dependency_overrides.clear()


async def test_usage_reads_once_and_exposes_no_personal_data(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    app.dependency_overrides[get_current_admin] = lambda: uuid.uuid4()
    today = usage_day(datetime.now(UTC))
    reads: list[date] = []

    async def _daily(_self: LlmUsageStore, *, since: date) -> list[DailyUsageRow]:
        reads.append(since)
        return [_row(today)]

    monkeypatch.setattr(LlmUsageStore, "daily", _daily)
    async with client:
        response = await client.get("/v1/admin/usage?days=1")

    assert response.status_code == 200
    assert reads == [today.replace(day=1)]
    body = response.json()
    assert set(body) == {
        "daily_token_limit",
        "timezone",
        "days",
        "since",
        "today",
        "monthly_budget_usd",
        "month",
        "rows",
    }
    [row] = body["rows"]
    assert set(row) == {
        "day",
        "user_id",
        "model",
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "calls",
        "unknown_calls",
        "cost_micros",
        "model_priced",
        "estimated_calls",
        "estimated_cost_micros",
        "uncosted_calls",
        "plan",
    }
    assert (row["cost_micros"], row["plan"]) == (2000, "free")


async def test_usage_without_admin_is_401(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def _never(_self: LlmUsageStore, *, since: date) -> list[DailyUsageRow]:
        raise AssertionError("no debería leer el uso")

    monkeypatch.setattr(LlmUsageStore, "daily", _never)
    headers = {"Authorization": f"Bearer {create_access_token(str(uuid.uuid4()))}"}
    async with client:
        assert (await client.get("/v1/admin/usage")).status_code == 401
        assert (await client.get("/v1/admin/usage", headers=headers)).status_code == 401


async def test_the_same_token_passes_the_gate_with_an_admin(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Control del test de arriba: lo que rechaza es no ser admin, no el token."""

    async def _admin_db() -> AsyncIterator[_FakeSession]:
        yield _FakeSession(is_admin=True)

    async def _empty(_self: LlmUsageStore, *, since: date) -> list[DailyUsageRow]:
        return []

    app.dependency_overrides[get_db] = _admin_db
    monkeypatch.setattr(LlmUsageStore, "daily", _empty)
    headers = {"Authorization": f"Bearer {create_access_token(str(uuid.uuid4()))}"}
    async with client:
        assert (await client.get("/v1/admin/usage", headers=headers)).status_code == 200


async def test_daily_reads_usage_and_plan_in_one_query() -> None:
    """Un solo ``SELECT`` con el join por la FK, y de ``users`` solo ``premium_until``."""
    statements: list[Select[tuple[object, ...]]] = []

    class _Capture:
        async def execute(self, stmt: Select[tuple[object, ...]]) -> list[object]:
            statements.append(stmt)
            return []

    assert await LlmUsageStore(_Capture()).daily(since=date(2026, 12, 1)) == []  # type: ignore[arg-type]

    [stmt] = statements
    sql = " ".join(str(stmt.compile(dialect=postgresql.dialect())).split())
    assert "FROM llm_usage_daily JOIN users ON users.id = llm_usage_daily.user_id WHERE" in sql
    assert [part.split(",")[0].split()[0] for part in sql.split("users.")[1:]] == [
        "premium_until",
        "id",
    ]
