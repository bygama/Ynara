"""``GET /v1/users/me/export`` sin DB (UNIT): armado del envelope, secretos, 401 y 429.

El test de integración (``test_users_export.py``) cubre el camino real contra Postgres;
este corre en el run default y ejercita lo que más fácil se rompe sin DB:

- El armado del ``AccountExport`` desde los dicts JSON-safe de los stores (strict).
  Los stores y las dos queries propias del service se reemplazan por dobles con el
  MISMO shape que devuelven los reales.
- Que ni el ``token`` de push ni el ``password_hash`` lleguen al cuerpo.
- El 401 sin token o con identidad caduca, y el 429 del bucket compartido con
  ``GET /v1/memory/export``.

Todo con datos sintéticos.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.dialects import postgresql

from app.core.config import Settings
from app.core.deps import get_db, get_embedder, get_reranker, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.enums import Mode, TurnRole
from app.llm.clients.embedding import FakeEmbeddingClient
from app.llm.clients.reranker import FakeReranker
from app.main import app
from app.models.user import User
from app.schemas.account_export import AccountSessionExport, AccountTurnExport
from app.schemas.conversation_turn import ConversationTurnOut
from app.schemas.memory_api import MemoryExport
from app.services import account_export as account_export_module

_PUSH_TOKEN = "push-token-sintetico-no-real-0123456789"
_PASSWORD_HASH = "$2b$12$hash-sintetico-que-nunca-debe-salir"
_TURN_TEXT = "turno sintetico todavia sin consolidar"
_NOW = datetime(2026, 11, 20, 12, 0, tzinfo=UTC)


def _bearer(user_id: uuid.UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id))}"}


def _user(user_id: uuid.UUID) -> User:
    """Un ``User`` transitorio (sin DB) con un hash que NO debe viajar."""
    return User(
        id=user_id,
        email="persona@example.com",
        password_hash=_PASSWORD_HASH,
        display_name="Persona",
        is_ephemeral=False,
        onboarding_completed=True,
        is_admin=True,
        time_zone="America/Argentina/Buenos_Aires",
        preferences={"interested_modes": ["estudio"]},
        retention_sensitive_days=180,
        created_at=_NOW,
        updated_at=_NOW,
    )


class _FakeMemoryService:
    def __init__(self, *args: object, **kwargs: object) -> None:
        pass

    async def export_all(self) -> MemoryExport:
        return MemoryExport(version=1, exported_at=_NOW, semantic=[], episodic=[], procedural=[])


def _fake_store(method: str, rows: list[dict[str, Any]]) -> type:
    """Clase doble de un store de dominio: ``method`` devuelve ``rows`` tal cual."""

    class _Store:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

    async def _list(self: object, **kwargs: object) -> list[dict[str, Any]]:
        return rows

    setattr(_Store, method, _list)
    return _Store


def _patch_service(
    monkeypatch: pytest.MonkeyPatch, *, user_id: uuid.UUID, session_id: uuid.UUID
) -> None:
    """Reemplaza los stores y las queries propias del service por dobles sin DB."""
    mod = account_export_module
    monkeypatch.setattr(mod, "MemoryService", _FakeMemoryService)
    monkeypatch.setattr(
        mod,
        "CalendarEventStore",
        _fake_store(
            "list_all",
            [
                {
                    "id": str(uuid.uuid4()),
                    "title": "Turno sintetico",
                    "start_at": "2026-11-21T15:00:00Z",
                    "duration_min": 30,
                    "mode": "productividad",
                    "status": "confirmed",
                    "location": None,
                    "time_zone": None,
                    "all_day": False,
                    "recurrence": None,
                    "notes": "Nota sintetica",
                    "meeting_url": "https://meet.example.com/abc",
                }
            ],
        ),
    )
    monkeypatch.setattr(
        mod,
        "TaskStore",
        _fake_store(
            "list_tasks",
            [
                {
                    "id": str(uuid.uuid4()),
                    "title": "Tarea sintetica",
                    "status": "pending",
                    "scheduled_at": None,
                    "duration_min": None,
                    "completed_at": "2026-11-21T18:00:00Z",
                }
            ],
        ),
    )
    monkeypatch.setattr(
        mod,
        "ReminderStore",
        _fake_store(
            "list_all",
            [
                {
                    "id": str(uuid.uuid4()),
                    "text": "Recordatorio sintetico",
                    "remind_at": "2026-11-22T09:00:00Z",
                    "status": "pending",
                }
            ],
        ),
    )
    monkeypatch.setattr(
        mod,
        "DeviceTokenStore",
        _fake_store(
            "list_for_user",
            [
                {
                    "id": str(uuid.uuid4()),
                    "platform": "android",
                    "token": _PUSH_TOKEN,
                    "last_seen_at": "2026-11-20T10:00:00Z",
                }
            ],
        ),
    )

    class _FakeTurnStore:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def list_for_session(self, sid: uuid.UUID) -> list[ConversationTurnOut]:
            return [
                ConversationTurnOut(
                    id=uuid.uuid4(),
                    user_id=user_id,
                    session_id=sid,
                    role=TurnRole.USER,
                    content=_TURN_TEXT,
                    seq=0,
                    created_at=_NOW,
                    updated_at=_NOW + timedelta(minutes=1),
                )
            ]

    monkeypatch.setattr(mod, "ConversationTurnStore", _FakeTurnStore)

    async def _sessions(self: object) -> list[AccountSessionExport]:
        return [
            AccountSessionExport(id=session_id, mode=Mode.ESTUDIO, started_at=_NOW, ended_at=None)
        ]

    async def _with_turns(self: object) -> set[uuid.UUID]:
        return {session_id}

    monkeypatch.setattr(mod.AccountExportService, "_list_sessions", _sessions)
    monkeypatch.setattr(mod.AccountExportService, "_session_ids_with_turns", _with_turns)


async def _get_paths(
    db: MagicMock,
    paths: list[str],
    *,
    headers: dict[str, str] | None,
    store: InMemoryTokenStore | None = None,
) -> list[httpx.Response]:
    async def _override_db() -> AsyncIterator[MagicMock]:
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_embedder] = lambda: FakeEmbeddingClient()
    app.dependency_overrides[get_reranker] = lambda: FakeReranker()
    if store is not None:
        app.dependency_overrides[get_token_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return [await client.get(path, headers=headers or {}) for path in paths]
    finally:
        app.dependency_overrides.clear()


async def _get_export(
    db: MagicMock, *, headers: dict[str, str] | None, store: InMemoryTokenStore | None = None
) -> httpx.Response:
    [resp] = await _get_paths(db, ["/v1/users/me/export"], headers=headers, store=store)
    return resp


def _db_with_user(user: User | None) -> MagicMock:
    db = MagicMock()
    # ``session.get(Modelo, id)``: el User para ``User``; sin conexión de Google Calendar
    # para ``GoogleCalendarLink`` (ADR-041).
    db.get = AsyncMock(side_effect=lambda model, _pk: user if model is User else None)
    db.commit = AsyncMock()
    return db


@pytest.mark.asyncio
async def test_export_arma_todo_el_envelope(monkeypatch: pytest.MonkeyPatch) -> None:
    user_id = uuid.uuid4()
    session_id = uuid.uuid4()
    _patch_service(monkeypatch, user_id=user_id, session_id=session_id)
    db = _db_with_user(_user(user_id))

    resp = await _get_export(db, headers=_bearer(user_id))

    assert resp.status_code == 200
    assert resp.headers["content-disposition"] == 'attachment; filename="ynara-account-export.json"'
    body = resp.json()
    assert body["version"] == 1
    assert set(body) == {
        "version",
        "exported_at",
        "profile",
        "memory",
        "sessions",
        "turns",
        "events",
        "tasks",
        "reminders",
        "devices",
        "google_calendar",
    }
    assert body["google_calendar"] is None
    assert body["profile"]["id"] == str(user_id)
    assert body["memory"]["version"] == 1
    assert body["sessions"] == [
        {
            "id": str(session_id),
            "mode": "estudio",
            "started_at": "2026-11-20T12:00:00Z",
            "ended_at": None,
        }
    ]
    assert [t["content"] for t in body["turns"]] == [_TURN_TEXT]
    assert set(body["turns"][0]) == set(AccountTurnExport.model_fields)
    [event] = body["events"]
    assert (event["notes"], event["meeting_url"]) == (
        "Nota sintetica",
        "https://meet.example.com/abc",
    )
    [task] = body["tasks"]
    assert task["completed_at"] == "2026-11-21T18:00:00Z"
    assert len(body["reminders"]) == 1
    assert set(body["devices"][0]) == {"id", "platform", "last_seen_at"}
    # Solo lectura: el export no commitea nada.
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_export_no_trae_secretos(monkeypatch: pytest.MonkeyPatch) -> None:
    user_id = uuid.uuid4()
    _patch_service(monkeypatch, user_id=user_id, session_id=uuid.uuid4())

    resp = await _get_export(_db_with_user(_user(user_id)), headers=_bearer(user_id))

    assert resp.status_code == 200
    assert _PUSH_TOKEN not in resp.text
    assert _PASSWORD_HASH not in resp.text
    profile = resp.json()["profile"]
    assert "password_hash" not in profile
    assert "is_admin" not in profile
    assert all("token" not in d for d in resp.json()["devices"])
    # El turno no expone la marca interna de consolidación ni el user_id.
    turn = resp.json()["turns"][0]
    assert "updated_at" not in turn
    assert "user_id" not in turn


@pytest.mark.asyncio
async def test_export_sin_token_401() -> None:
    db = _db_with_user(None)
    resp = await _get_export(db, headers=None)
    assert resp.status_code == 401
    db.get.assert_not_awaited()


@pytest.mark.asyncio
async def test_export_identidad_caduca_401(monkeypatch: pytest.MonkeyPatch) -> None:
    """Token válido pero sin fila en ``users``: 401 (re-autenticarse), nunca 404."""
    user_id = uuid.uuid4()
    _patch_service(monkeypatch, user_id=user_id, session_id=uuid.uuid4())

    resp = await _get_export(_db_with_user(None), headers=_bearer(user_id))

    assert resp.status_code == 401
    assert resp.headers.get("WWW-Authenticate") == "Bearer"


def _ratelimit_settings(*, export_max: int) -> Settings:
    return Settings(
        _env_file=None,  # type: ignore[call-arg]
        DATABASE_URL="postgresql://test:test@localhost/test",
        REDIS_URL="redis://localhost:6379/0",
        JWT_SECRET="test-secret-no-usar-en-prod-min-32b",
        MEMORY_EXPORT_MAX_REQUESTS=export_max,
        MEMORY_EXPORT_WINDOW_SECONDS=3600,
    )


_MEMORY_EXPORT = "/v1/memory/export"
_ACCOUNT_EXPORT = "/v1/users/me/export"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "paths",
    [[_MEMORY_EXPORT, _ACCOUNT_EXPORT], [_ACCOUNT_EXPORT, _MEMORY_EXPORT]],
    ids=["memoria-y-despues-cuenta", "cuenta-y-despues-memoria"],
)
async def test_export_comparte_cuota_con_export_de_memoria(
    monkeypatch: pytest.MonkeyPatch, paths: list[str]
) -> None:
    """Con cuota 1, la primera ruta la gasta y la otra da 429, en las dos direcciones.

    Las dos rutas pasan por HTTP: si una de las dos dejara de usar el bucket del
    export de memoria, la segunda request daría 200.
    """
    settings = _ratelimit_settings(export_max=1)
    for target in ("app.core.ratelimit", "app.api.v1.users", "app.api.v1.memory"):
        monkeypatch.setattr(f"{target}.get_settings", lambda: settings)
    monkeypatch.setattr("app.api.v1.memory.MemoryService", _FakeMemoryService)
    user_id = uuid.uuid4()
    _patch_service(monkeypatch, user_id=user_id, session_id=uuid.uuid4())
    store = InMemoryTokenStore()

    first, second = await _get_paths(
        _db_with_user(_user(user_id)), paths, headers=_bearer(user_id), store=store
    )

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.headers.get("Retry-After") == "3600"


@pytest.mark.asyncio
@pytest.mark.parametrize("path", [_MEMORY_EXPORT, _ACCOUNT_EXPORT])
async def test_los_exports_no_se_guardan_en_cache(
    monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    """Los dos exports traen datos descifrados: ``Cache-Control: no-store``."""
    monkeypatch.setattr("app.api.v1.memory.MemoryService", _FakeMemoryService)
    user_id = uuid.uuid4()
    _patch_service(monkeypatch, user_id=user_id, session_id=uuid.uuid4())

    [resp] = await _get_paths(_db_with_user(_user(user_id)), [path], headers=_bearer(user_id))

    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_export_sin_cuota_no_toca_la_db(monkeypatch: pytest.MonkeyPatch) -> None:
    """El 429 sale antes de leer nada: ni el perfil."""
    settings = _ratelimit_settings(export_max=0)
    for target in ("app.core.ratelimit", "app.api.v1.users"):
        monkeypatch.setattr(f"{target}.get_settings", lambda: settings)
    user_id = uuid.uuid4()
    db = _db_with_user(_user(user_id))

    resp = await _get_export(db, headers=_bearer(user_id), store=InMemoryTokenStore())

    assert resp.status_code == 429
    db.get.assert_not_awaited()


@pytest.mark.asyncio
async def test_turnos_siguen_el_orden_de_sesiones_y_listados_sin_limite(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Turnos en el orden de ``sessions``, solo de sesiones vivas, y listas sin tope.

    Tres sesiones (dos con turnos) más una con turnos que no está en la lista ordenada
    (va al final). Además fija que agenda, tareas y recordatorios se piden SIN ``limit``:
    el export no trunca.
    """
    user_id = uuid.uuid4()
    s_old, s_mid, s_new, s_orphan = (uuid.uuid4() for _ in range(4))
    _patch_service(monkeypatch, user_id=user_id, session_id=s_old)
    mod = account_export_module

    async def _sessions(self: object) -> list[AccountSessionExport]:
        return [
            AccountSessionExport(
                id=sid, mode=Mode.ESTUDIO, started_at=_NOW + timedelta(hours=i), ended_at=None
            )
            for i, sid in enumerate((s_old, s_mid, s_new))
        ]

    async def _with_turns(self: object) -> set[uuid.UUID]:
        return {s_new, s_orphan, s_old}

    monkeypatch.setattr(mod.AccountExportService, "_list_sessions", _sessions)
    monkeypatch.setattr(mod.AccountExportService, "_session_ids_with_turns", _with_turns)

    calls: list[uuid.UUID] = []

    class _RecordingTurnStore:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def list_for_session(self, sid: uuid.UUID) -> list[ConversationTurnOut]:
            calls.append(sid)
            return [
                ConversationTurnOut(
                    id=uuid.uuid4(),
                    user_id=user_id,
                    session_id=sid,
                    role=TurnRole.USER,
                    content=_TURN_TEXT,
                    seq=0,
                    created_at=_NOW,
                    updated_at=_NOW,
                )
            ]

    monkeypatch.setattr(mod, "ConversationTurnStore", _RecordingTurnStore)

    list_kwargs: dict[str, dict[str, object]] = {}

    def _recording_store(name: str, method: str) -> type:
        class _Store:
            def __init__(self, *args: object, **kwargs: object) -> None:
                pass

        async def _list(self: object, **kwargs: object) -> list[dict[str, Any]]:
            list_kwargs[name] = kwargs
            return []

        setattr(_Store, method, _list)
        return _Store

    monkeypatch.setattr(mod, "CalendarEventStore", _recording_store("events", "list_all"))
    monkeypatch.setattr(mod, "TaskStore", _recording_store("tasks", "list_tasks"))
    monkeypatch.setattr(mod, "ReminderStore", _recording_store("reminders", "list_all"))

    resp = await _get_export(_db_with_user(_user(user_id)), headers=_bearer(user_id))

    assert resp.status_code == 200
    # s_mid no tiene turnos: no se consulta. El huérfano va al final.
    assert calls == [s_old, s_new, s_orphan]
    assert [t["session_id"] for t in resp.json()["turns"]] == [
        str(s_old),
        str(s_new),
        str(s_orphan),
    ]
    assert list_kwargs == {"events": {}, "tasks": {}, "reminders": {}}


class _RecordingSession:
    """``AsyncSession`` doble: guarda cada ``select`` y devuelve una lista vacía."""

    def __init__(self) -> None:
        self.statements: list[Any] = []

    async def execute(self, stmt: Any) -> Any:
        self.statements.append(stmt)
        result = MagicMock()
        result.scalars.return_value.all.return_value = []
        return result


@pytest.mark.parametrize("method", ["_list_sessions", "_session_ids_with_turns"])
async def test_queries_propias_filtran_por_el_user_del_jwt(method: str) -> None:
    """Sin este filtro, ``_session_ids_with_turns`` no lo detecta ningún otro test:
    ``list_for_session`` también filtra por ``user_id`` y tapa el error.
    """
    user_id = uuid.uuid4()
    session = _RecordingSession()
    service = account_export_module.AccountExportService(
        session,  # type: ignore[arg-type]
        user_id,
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
    )

    await getattr(service, method)()

    [stmt] = session.statements
    where = stmt.whereclause.compile(dialect=postgresql.dialect())
    assert ".user_id = " in str(where)
    assert list(where.params.values()) == [user_id]


async def test_sesiones_de_la_mas_vieja_a_la_mas_nueva() -> None:
    """El orden de ``turns`` sigue al de ``sessions``: los dos dependen de este ORDER BY."""
    session = _RecordingSession()
    service = account_export_module.AccountExportService(
        session,  # type: ignore[arg-type]
        uuid.uuid4(),
        embedder=FakeEmbeddingClient(),
        reranker=FakeReranker(),
    )

    await service._list_sessions()

    [stmt] = session.statements
    sql = str(stmt.compile(dialect=postgresql.dialect()))
    assert sql.endswith("ORDER BY sessions.started_at ASC, sessions.id ASC")
