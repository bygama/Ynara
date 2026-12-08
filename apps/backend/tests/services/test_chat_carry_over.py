"""``carry_over_messages``: lo que pasa de una sesión a la siguiente al cambiar de modo.

Unit puro (sin DB): arma ``ConversationTurnOut`` en memoria. ADR-038 D2: los últimos 3
intercambios, recortados, y nada si alguno es una respuesta a una crisis.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from app.enums import TurnRole
from app.llm.crisis import CRISIS_RESPONSE
from app.schemas.conversation_turn import ConversationTurnOut, TurnAction
from app.services.chat import (
    CARRY_OVER_EXCHANGES,
    CARRY_OVER_MAX_CHARS,
    carry_over_messages,
)
from app.services.turn_actions import ACTIONS_LINE_PREFIX

_NOW = datetime(2026, 12, 8, tzinfo=UTC)
_USER = uuid.uuid4()
_SESSION = uuid.uuid4()


def _turns(*pairs: tuple[str, str]) -> list[ConversationTurnOut]:
    turns: list[ConversationTurnOut] = []
    for index, (user_text, model_text) in enumerate(pairs):
        for offset, (role, content) in enumerate(
            ((TurnRole.USER, user_text), (TurnRole.MODEL, model_text))
        ):
            turns.append(
                ConversationTurnOut(
                    id=uuid.uuid4(),
                    user_id=_USER,
                    session_id=_SESSION,
                    role=role,
                    content=content,
                    seq=2 * index + offset,
                    created_at=_NOW,
                    updated_at=_NOW,
                )
            )
    return turns


def test_keeps_only_the_last_three_exchanges_in_order() -> None:
    turns = _turns(("u0", "m0"), ("u1", "m1"), ("u2", "m2"), ("u3", "m3"))

    messages = carry_over_messages(turns)

    assert CARRY_OVER_EXCHANGES == 3
    assert [(m.role, m.content) for m in messages] == [
        ("user", "u1"),
        ("assistant", "m1"),
        ("user", "u2"),
        ("assistant", "m2"),
        ("user", "u3"),
        ("assistant", "m3"),
    ]


def test_does_not_start_with_an_orphan_assistant_turn() -> None:
    turns = _turns(("u0", "m0"), ("u1", "m1"))[1:]

    messages = carry_over_messages(turns)

    assert [m.content for m in messages] == ["u1", "m1"]


def test_truncates_long_messages() -> None:
    long_text = "a" * (CARRY_OVER_MAX_CHARS * 3)

    (user, model) = carry_over_messages(_turns(("corto", long_text)))

    assert user.content == "corto"
    assert len(model.content) <= CARRY_OVER_MAX_CHARS
    assert model.content.endswith("…")


def test_the_actions_record_survives_the_clip() -> None:
    """El registro de acciones va después del recorte: un texto largo no se lo come."""
    turns = _turns(("agendame el café", "a" * (CARRY_OVER_MAX_CHARS * 3)))
    action = TurnAction(
        name="calendar.create_event", status="ok", id=str(uuid.UUID(int=1)), effect="created"
    )
    turns[1] = turns[1].model_copy(update={"actions": [action]})

    (_, model) = carry_over_messages(turns)

    clipped, line = model.content.split("\n\n")
    assert len(clipped) <= CARRY_OVER_MAX_CHARS
    assert line.startswith(ACTIONS_LINE_PREFIX)
    assert f"id={action.id}" in line


def test_a_crisis_reply_carries_nothing() -> None:
    turns = _turns(("hola", "hola!"), ("no doy más", CRISIS_RESPONSE), ("ok", "acá estoy"))

    assert carry_over_messages(turns) == []


def test_no_turns_carry_nothing() -> None:
    assert carry_over_messages([]) == []
