"""Qué dice ``POST /v1/onboarding`` sobre lo que se guardó en memoria, sin DB (UNIT)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport

from app.core.deps import get_db, get_embedder, get_reranker, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.llm.clients.reranker import FakeReranker
from app.main import app
from app.models.user import User
from app.schemas.memory import SemanticMemoryCreate
from app.services import onboarding_seed

_ABOUT = {
    "dedication": "ambos",
    "study_what": "ingenieria",
    "work_what": "freelance",
    "purpose": "organizarme",
    "interests": "musica",
}


class _Savepoint:
    """Al salir con error, deja la memoria como estaba al entrar."""

    def __init__(self, memory: _Memory) -> None:
        self.memory = memory

    async def __aenter__(self) -> _Savepoint:
        self.before = (list(self.memory.facts), list(self.memory.preferences))
        return self

    async def __aexit__(self, exc_type: object, *_exc: object) -> bool:
        if exc_type is not None:
            self.memory.facts, self.memory.preferences = self.before
        return False


class _Memory:
    """Lo que se escribió. ``fails``: los textos con los que falla el embedder."""

    def __init__(self, *, fails: tuple[str, ...] = ()) -> None:
        self.fails = fails
        self.facts: list[str] = []
        self.preferences: list[object] = []

    async def add(self, payload: SemanticMemoryCreate) -> SimpleNamespace:
        if any(text in payload.content for text in self.fails):
            raise RuntimeError("embedder caido")
        self.facts.append(payload.content)
        return SimpleNamespace(id=uuid.uuid4())

    async def upsert(self, payload: Any) -> SimpleNamespace:
        self.preferences.append(payload.value)
        return SimpleNamespace(id=uuid.uuid4())


def _user(**preferences: object) -> User:
    now = datetime.now(UTC)
    return User(
        id=uuid.uuid4(),
        email="ana@example.com",
        is_ephemeral=False,
        onboarding_completed=False,
        time_zone="America/Argentina/Buenos_Aires",
        retention_sensitive_days=180,
        preferences=preferences,
        created_at=now,
        updated_at=now,
    )


async def _send(
    monkeypatch: pytest.MonkeyPatch,
    memory: _Memory,
    *,
    user: User | None = None,
    seeded: bool = False,
    wiped_at: datetime | None = None,
    queries: list[str] | None = None,
    **intake: object,
) -> dict[str, Any]:
    user = user or _user()
    db = MagicMock()
    # Primero el perfil, después la hora del último borrado de toda la memoria.
    db.scalar = AsyncMock(side_effect=[user, wiped_at])
    found = MagicMock()
    found.first.return_value = (uuid.uuid4(),) if seeded else None
    db.execute = AsyncMock(return_value=found)
    db.begin_nested = MagicMock(side_effect=lambda: _Savepoint(memory))
    db.flush, db.commit, db.refresh = AsyncMock(), AsyncMock(), AsyncMock()

    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    monkeypatch.setattr(onboarding_seed, "SemanticMemoryStore", lambda *_a: memory)
    monkeypatch.setattr(onboarding_seed, "ProceduralMemoryStore", lambda *_a: memory)
    monkeypatch.setattr(
        onboarding_seed, "AuditStore", lambda *_a: SimpleNamespace(record=AsyncMock())
    )
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_token_store] = lambda: InMemoryTokenStore()
    app.dependency_overrides[get_embedder] = lambda: MagicMock()
    app.dependency_overrides[get_reranker] = lambda: FakeReranker()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            res = await client.post(
                "/v1/onboarding",
                json={
                    "display_name": "Ana",
                    "interested_modes": ["estudio"],
                    "a11y": {"text_size": "md", "high_contrast": False, "motion": "auto"},
                    **intake,
                },
                headers={"Authorization": f"Bearer {create_access_token(str(user.id))}"},
            )
    finally:
        app.dependency_overrides.clear()
    assert res.status_code == 200
    if queries is not None:
        queries += [str(call.args[0]) for call in db.execute.await_args_list]
    db.commit.assert_awaited_once()
    body: dict[str, Any] = res.json()
    # Lo operativo se guarda siempre, y la respuesta sigue siendo el perfil.
    assert (body["display_name"], body["onboarding_completed"]) == ("Ana", True)
    assert body["preferences"]["interested_modes"] == ["estudio"]
    return body


def _facts(body: dict[str, Any]) -> tuple[int, int, str | None]:
    return body["facts_saved"], body["facts_failed"], body["facts_skipped"]


async def test_a_new_account_saves_everything(monkeypatch: pytest.MonkeyPatch) -> None:
    memory = _Memory()
    body = await _send(monkeypatch, memory, mood=["tranqui"], about=_ABOUT)
    assert _facts(body) == (6, 0, None)
    assert len(memory.facts) == 5
    assert memory.preferences == [{"dedication": "ambos"}]
    # El contenido no vuelve en la respuesta.
    assert "ingenieria" not in str(body)


async def test_what_the_embedder_could_not_save_is_counted(monkeypatch: pytest.MonkeyPatch) -> None:
    """La dedicación no pasa por el embedder: se guarda igual, y no tapa el fallo."""
    down = _Memory(fails=("",))
    assert _facts(await _send(monkeypatch, down, about=_ABOUT)) == (1, 4, None)


async def test_if_one_fact_fails_none_is_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    """Guardar una parte dejaría la marca que saltea el reintento, y el resto se perdería."""
    partial = _Memory(fails=("freelance",))
    assert _facts(await _send(monkeypatch, partial, about=_ABOUT)) == (1, 4, None)
    assert partial.facts == []
    assert partial.preferences == [{"dedication": "ambos"}]


async def test_with_memory_paused_nothing_is_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    memory = _Memory()
    body = await _send(
        monkeypatch, memory, user=_user(memory_paused=True), mood=["tranqui"], about=_ABOUT
    )
    assert _facts(body) == (0, 0, "paused")
    assert (memory.facts, memory.preferences) == ([], [])
    assert body["preferences"]["memory_paused"] is True


async def test_a_second_time_says_it_was_already_saved(monkeypatch: pytest.MonkeyPatch) -> None:
    memory = _Memory()
    body = await _send(monkeypatch, memory, seeded=True, about=_ABOUT)
    assert _facts(body) == (0, 0, "already_saved")
    assert (memory.facts, memory.preferences) == ([], [])


@pytest.mark.parametrize("wiped_at", [None, datetime(2026, 12, 1, tzinfo=UTC)])
async def test_only_the_marks_after_the_last_wipe_count(
    monkeypatch: pytest.MonkeyPatch, wiped_at: datetime | None
) -> None:
    """Las dos marcas: la de los hechos y la de la dedicación."""
    queries: list[str] = []
    await _send(monkeypatch, _Memory(), wiped_at=wiped_at, queries=queries, about=_ABOUT)
    assert len(queries) == 2
    for sql in queries:
        assert ("audit_log.created_at >" in sql) is (wiped_at is not None)


async def test_the_mark_of_a_deleted_fact_does_not_count(monkeypatch: pytest.MonkeyPatch) -> None:
    """Las dos marcas valen solo si lo que guardaron sigue ahí."""
    queries: list[str] = []
    await _send(monkeypatch, _Memory(), queries=queries, about=_ABOUT)
    assert len(queries) == 2
    for sql, table in zip(queries, ("semantic_memory", "procedural_memory"), strict=True):
        assert (
            f"JOIN {table} ON {table}.id = audit_log.target_id"
            f" AND {table}.user_id = audit_log.user_id"
        ) in " ".join(sql.split())


async def test_with_nothing_to_save_there_is_nothing_to_say(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert _facts(await _send(monkeypatch, _Memory(), seeded=True)) == (0, 0, None)
