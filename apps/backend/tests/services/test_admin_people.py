"""Las cuentas del panel admin: el mail tapado, el costo y la consulta.

Lo puro corre sin DB. La consulta (última charla, chats y días del rango, orden, que las
subconsultas no multipliquen filas) va contra Postgres, en los tests de integración.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import Mode, TurnRole
from app.models.admin_audit import AdminAudit
from app.models.conversation_turn import ConversationTurn
from app.models.llm_usage import LlmUsageDaily
from app.models.session import ChatSession
from app.models.user import User
from app.services import admin_people
from app.services.admin_people import (
    AdminPeopleService,
    _sum_costs,
    mask_email,
    safe_display_name,
)
from app.services.admin_range import range_window
from app.services.usage import DailyUsageRow

_PRICED = "claude-sonnet-5-5"
_A, _B = uuid.uuid4(), uuid.uuid4()


@pytest.mark.parametrize(
    ("email", "masked"),
    [
        ("sofia@gmail.com", "so•••@gmail.com"),
        ("juan@correo.edu.ar", "ju•••@correo.edu.ar"),
        ("ana@gmail.com", "a•••@gmail.com"),
        ("jo@gmail.com", "•••@gmail.com"),
        ("j@gmail.com", "•••@gmail.com"),
        ('"a@b"@gmail.com', '"a•••@gmail.com'),
        ("sin-arroba", "•••"),
        (None, None),
    ],
)
def test_mask_email(email: str | None, masked: str | None) -> None:
    assert mask_email(email) == masked


@pytest.mark.parametrize(
    ("name", "shown"),
    [
        (None, None),
        ("Sofi Pérez", "Sofi Pérez"),
        ("María Arroba", "María Arroba"),
        ("otra@gmail.com", "ot•••@gmail.com"),
        ("Sofi otra@gmail.com", "Sofi ot•••@gmail.com"),
        ("otra@gmail.com juan@x.com", "ot•••@gmail.com ju•••@x.com"),
        ("otra@gmail", "ot•••@gmail"),
        # Otras arrobas de Unicode.
        ("otra\uff20gmail.com", "ot•••@gmail.com"),
        ("otra\ufe6bgmail.com", "ot•••@gmail.com"),
        # Queda una arroba afuera de un mail tapado.
        ("otra @ gmail.com", None),
        ("otra @gmail", None),
        ("otra.persona@", None),
        ("otra•@ gmail.com", None),
        ("otra@gmail.com@x.com", None),
        ("@sofi", None),
        # Escrito con palabras.
        ("otra arroba gmail punto com", None),
        ("otraARROBAgmail.com", None),
        ("otra (at) gmail.com", None),
        ("otra[ AT ]gmail.com", None),
    ],
)
def test_an_email_used_as_a_name_is_hidden(name: str | None, shown: str | None) -> None:
    assert safe_display_name(name, "cuenta@example.com") == shown


@pytest.mark.parametrize(
    ("name", "email", "shown"),
    [
        ("sofia.gomez92", "sofia.gomez92@gmail.com", None),
        ("Soy SOFIA.Gomez92!", "sofia.gomez92@gmail.com", None),
        ("sofia.gomez92", "Sofia.Gomez92+ynara@gmail.com", None),
        # Tapado no la muestra; repetida al lado, sí.
        ("sofia.gomez92@gmail.com", "sofia.gomez92@gmail.com", "so•••@gmail.com"),
        ("sofia.gomez92 sofia.gomez92@x.com", "sofia.gomez92@gmail.com", None),
        # Solo letras: es su nombre.
        ("Sofia", "sofia@gmail.com", "Sofia"),
        ("Sofia Gómez", "sofia+ynara@gmail.com", "Sofia Gómez"),
        # Muy corta para decir algo.
        ("J2 Pérez", "j2@gmail.com", "J2 Pérez"),
        ("Sofi", None, "Sofi"),
    ],
)
def test_the_local_part_of_the_account_is_not_shown_as_a_name(
    name: str, email: str | None, shown: str | None
) -> None:
    assert safe_display_name(name, email) == shown


def _usage(
    user_id: uuid.UUID, *, model: str = _PRICED, unknown_calls: int = 0, cost: int = 100
) -> DailyUsageRow:
    return DailyUsageRow(
        day=date(2026, 12, 29),
        user_id=user_id,
        model=model,
        prompt_tokens=10,
        completion_tokens=0,
        calls=2,
        unknown_calls=unknown_calls,
        cost_micros=cost,
    )


def test_costs_add_up_per_person() -> None:
    costs = _sum_costs([_usage(_A), _usage(_A, cost=50), _usage(_B, cost=7)])
    assert costs == {_A: (150, False), _B: (7, False)}


@pytest.mark.parametrize(
    "partial",
    [_usage(_A, unknown_calls=1), _usage(_A, cost=0), _usage(_A, model="sin-precio", cost=0)],
)
def test_estimated_or_uncosted_calls_leave_the_cost_incomplete(partial: DailyUsageRow) -> None:
    costs = _sum_costs([_usage(_A), partial, _usage(_A)])
    assert costs[_A] == (200 + partial.cost_micros, True)


# ---------- integración ----------

# 21:47 del 29/12 en Buenos Aires: en UTC ya es 30/12.
_NOW = datetime(2026, 12, 30, 0, 47, tzinfo=UTC)


@pytest.fixture
def _late_evening(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(admin_people, "range_window", lambda range_id: range_window(range_id, _NOW))


async def _user(session: AsyncSession, **fields: object) -> User:
    user = User(**fields)
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def _chat(
    session: AsyncSession, user: User, started_at: datetime, ended_at: datetime | None = None
) -> ChatSession:
    chat = ChatSession(user_id=user.id, mode=Mode.VIDA, started_at=started_at, ended_at=ended_at)
    session.add(chat)
    await session.flush()
    return chat


@pytest.mark.integration
@pytest.mark.usefixtures("_late_evening")
async def test_page_does_not_multiply_and_orders_by_last_chat(db_session: AsyncSession) -> None:
    await db_session.execute(delete(User))
    never = await _user(db_session, is_ephemeral=True)
    old = await _user(db_session, email="jo@example.com", google_sub="g-1", is_admin=True)
    recent = await _user(
        db_session,
        email="sofia@example.com",
        password_hash="x",
        display_name="Sofi",
        premium_until=_NOW + timedelta(days=5),
    )
    # recent: 3 sesiones, 2 días locales; una de antes del rango, que no cuenta. El turno
    # es lo más nuevo. 21:42 locales es 30/12 en UTC, pero el mismo 29/12 que las 20:47.
    chat = await _chat(db_session, recent, _NOW - timedelta(minutes=5))
    await _chat(db_session, recent, _NOW - timedelta(hours=1), _NOW - timedelta(minutes=50))
    await _chat(db_session, recent, _NOW - timedelta(days=2))
    await _chat(db_session, recent, _NOW - timedelta(days=20))
    for seq in range(3):
        db_session.add(
            ConversationTurn(
                user_id=recent.id,
                session_id=chat.id,
                role=TurnRole.USER,
                content=b"\x00",
                seq=seq,
                created_at=_NOW - timedelta(minutes=3 - seq),
            )
        )
    # old: solo una sesión fuera del rango, cerrada más tarde.
    ended = _NOW - timedelta(days=15)
    await _chat(db_session, old, ended - timedelta(hours=1), ended)
    # Dos modelos en un día y uno de antes del rango.
    for day, model, cost in (
        (date(2026, 12, 29), _PRICED, 100),
        (date(2026, 12, 23), "claude-haiku-5-5", 30),
        (date(2026, 12, 22), _PRICED, 5000),
    ):
        db_session.add(
            LlmUsageDaily(
                user_id=recent.id,
                day=day,
                model=model,
                prompt_tokens=10,
                completion_tokens=5,
                calls=1,
                cost_micros=cost,
            )
        )
    await db_session.flush()

    service = AdminPeopleService(db_session)
    page = await service.page(
        admin_id=old.id, range_id="7d", limit=50, offset=0, team_ids=[str(never.id)]
    )

    assert page.total == 3
    assert [p.user_id for p in page.items] == [recent.id, old.id, never.id]
    first, second, third = page.items
    assert (first.chats, first.active_days) == (3, 2)
    assert first.last_chat_at == _NOW - timedelta(minutes=1)
    assert first.cost_micros == 130
    assert (first.display_name, first.email_masked) == ("Sofi", "so•••@example.com")
    assert (first.sign_in, first.plan, first.is_team) == (["password"], "premium", False)
    assert (second.chats, second.active_days, second.cost_micros) == (0, 0, 0)
    assert second.last_chat_at == ended
    assert (second.sign_in, second.is_team, second.plan) == (["google"], True, "free")
    assert (third.last_chat_at, third.email_masked, third.sign_in) == (None, None, [])
    assert third.is_team

    last = await service.page(admin_id=old.id, range_id="7d", limit=1, offset=2, team_ids=[])
    assert (last.total, [p.user_id for p in last.items]) == (3, [never.id])

    await db_session.flush()
    audits = (await db_session.scalars(select(AdminAudit))).all()
    assert {(a.admin_id, a.action, a.target_type, a.target_id) for a in audits} == {
        (old.id, "people.list", "user", None)
    }
    assert sorted(a.meta["offset"] for a in audits) == [0, 2]
