"""Tests del token de los botones de un aviso (``app/core/push_action_token.py``, ADR-042)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.core.config import get_settings
from app.core.push_action_token import (
    PUSH_ACTION_AUDIENCE,
    PUSH_ACTION_LIFETIME,
    InvalidPushActionTokenError,
    _key,
    create_push_action_token,
    verify_push_action_token,
)
from app.core.security import create_access_token


def _token(**kwargs: object) -> tuple[str, uuid.UUID, uuid.UUID]:
    user_id, reminder_id = uuid.uuid4(), uuid.uuid4()
    token = create_push_action_token(
        user_id=user_id,
        reminder_id=reminder_id,
        settings=get_settings(),
        **kwargs,  # type: ignore[arg-type]
    )
    return token, user_id, reminder_id


def test_roundtrip_returns_the_user_and_the_reminder() -> None:
    token, user_id, reminder_id = _token()
    claims = verify_push_action_token(token, settings=get_settings())
    assert (claims.user_id, claims.reminder_id) == (user_id, reminder_id)
    assert claims.jti


def test_each_token_has_its_own_jti() -> None:
    settings = get_settings()
    first = verify_push_action_token(_token()[0], settings=settings)
    second = verify_push_action_token(_token()[0], settings=settings)
    assert first.jti != second.jti


def test_it_lasts_24_hours() -> None:
    now = datetime.now(UTC).replace(microsecond=0)
    token, _, _ = _token(now=now)
    claims = verify_push_action_token(token, settings=get_settings())
    assert claims.expires_at == now + PUSH_ACTION_LIFETIME


def test_an_expired_token_is_rejected() -> None:
    token, _, _ = _token(now=datetime.now(UTC) - PUSH_ACTION_LIFETIME - timedelta(seconds=5))
    with pytest.raises(InvalidPushActionTokenError):
        verify_push_action_token(token, settings=get_settings())


def test_a_wrong_audience_is_rejected() -> None:
    settings = get_settings()
    claims = {
        "aud": "otra-cosa",
        "sub": str(uuid.uuid4()),
        "rid": str(uuid.uuid4()),
        "jti": "j",
        "exp": int((datetime.now(UTC) + timedelta(hours=1)).timestamp()),
    }
    token = jwt.encode(claims, _key(settings), algorithm="HS256")
    with pytest.raises(InvalidPushActionTokenError):
        verify_push_action_token(token, settings=settings)


@pytest.mark.parametrize("missing", ["aud", "sub", "rid", "jti", "exp"])
def test_a_missing_claim_is_rejected(missing: str) -> None:
    settings = get_settings()
    claims = {
        "aud": PUSH_ACTION_AUDIENCE,
        "sub": str(uuid.uuid4()),
        "rid": str(uuid.uuid4()),
        "jti": "j",
        "exp": int((datetime.now(UTC) + timedelta(hours=1)).timestamp()),
    }
    del claims[missing]
    token = jwt.encode(claims, _key(settings), algorithm="HS256")
    with pytest.raises(InvalidPushActionTokenError):
        verify_push_action_token(token, settings=settings)


def test_a_malformed_reminder_id_is_rejected() -> None:
    settings = get_settings()
    claims = {
        "aud": PUSH_ACTION_AUDIENCE,
        "sub": str(uuid.uuid4()),
        "rid": "no-es-un-uuid",
        "jti": "j",
        "exp": int((datetime.now(UTC) + timedelta(hours=1)).timestamp()),
    }
    token = jwt.encode(claims, _key(settings), algorithm="HS256")
    with pytest.raises(InvalidPushActionTokenError):
        verify_push_action_token(token, settings=settings)


def test_an_access_token_does_not_work_as_an_action_token() -> None:
    with pytest.raises(InvalidPushActionTokenError):
        verify_push_action_token(create_access_token(str(uuid.uuid4())), settings=get_settings())


def test_an_action_token_is_not_signed_with_the_session_key() -> None:
    settings = get_settings()
    token, _, _ = _token()
    with pytest.raises(jwt.InvalidSignatureError):
        jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=["HS256"],
            audience=PUSH_ACTION_AUDIENCE,
        )


def test_a_tampered_token_is_rejected() -> None:
    token, _, _ = _token()
    head, body, signature = token.split(".")
    flipped = "A" if signature[-2] != "A" else "B"
    tampered = f"{head}.{body}.{signature[:-2]}{flipped}{signature[-1]}"
    with pytest.raises(InvalidPushActionTokenError):
        verify_push_action_token(tampered, settings=get_settings())
