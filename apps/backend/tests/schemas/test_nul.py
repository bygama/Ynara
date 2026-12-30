"""El carácter nulo en los textos que entran: un 422, no un error de la base."""

from __future__ import annotations

import base64
import uuid
from unittest.mock import MagicMock
from urllib.parse import quote

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from httpx import ASGITransport
from pydantic import ValidationError

from app.core.deps import get_db, get_embedder, get_reranker, get_token_store
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.main import app
from app.schemas.auth import RegisterRequest
from app.schemas.base import YnaraBaseModel
from app.schemas.device import DeviceRegister, DeviceUnregister
from app.schemas.onboarding import OnboardingIntake
from app.schemas.push import PushSubscriptionIn, PushUnsubscribeIn
from app.schemas.user import UserUpdate

_REGISTER = {"email": "ana@example.com", "password": "clave-sintetica-123"}
_INTAKE = {
    "interested_modes": ["estudio"],
    "a11y": {"text_size": "md", "high_contrast": False, "motion": "auto"},
}
_PUSH = "https://fcm.googleapis.com/fcm/send/abc"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


_POINT = ec.generate_private_key(ec.SECP256R1()).public_key()
_KEYS = {
    "p256dh": _b64(_POINT.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)),
    "auth": _b64(b"a" * 16),
}


@pytest.mark.parametrize(
    ("model", "body", "field"),
    [
        (UserUpdate, {"display_name": "Ana"}, "display_name"),
        (RegisterRequest, {**_REGISTER, "display_name": "Ana"}, "display_name"),
        (RegisterRequest, {**_REGISTER, "invite_code": "ABC-123"}, "invite_code"),
        (OnboardingIntake, {**_INTAKE, "display_name": "Ana"}, "display_name"),
        (DeviceRegister, {"platform": "ios", "token": "abc"}, "token"),
        (DeviceUnregister, {"token": "abc"}, "token"),
        (PushUnsubscribeIn, {"endpoint": _PUSH}, "endpoint"),
        (PushSubscriptionIn, {"endpoint": _PUSH, "keys": _KEYS}, "endpoint"),
        (PushSubscriptionIn, {"endpoint": _PUSH, "keys": _KEYS}, "p256dh"),
        (PushSubscriptionIn, {"endpoint": _PUSH, "keys": _KEYS}, "auth"),
    ],
)
def test_a_null_character_is_rejected(
    model: type[YnaraBaseModel], body: dict[str, object], field: str
) -> None:
    model.model_validate(body)
    target = {**_KEYS} if field in _KEYS else {**body}
    target[field] = f"{target[field]}\x00"
    bad = {**body, "keys": target} if field in _KEYS else target
    with pytest.raises(ValidationError) as exc:
        model.model_validate(bad)
    assert [(e["loc"][-1], e["type"]) for e in exc.value.errors()] == [(field, "text_nul")]


@pytest.mark.parametrize("method", ["GET", "PATCH", "DELETE"])
async def test_a_null_character_in_the_memory_key_is_a_422(method: str) -> None:
    """La key de una preferencia va a la consulta tal cual."""
    db = MagicMock()
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_token_store] = lambda: InMemoryTokenStore()
    app.dependency_overrides[get_embedder] = lambda: MagicMock()
    app.dependency_overrides[get_reranker] = lambda: MagicMock()
    try:
        async with httpx.AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            resp = await client.request(
                method,
                f"/v1/memory/procedural/{quote(chr(0))}clave",
                json={"value": {"a": 1}} if method == "PATCH" else None,
                headers={"Authorization": f"Bearer {create_access_token(str(uuid.uuid4()))}"},
            )
    finally:
        app.dependency_overrides.clear()
    assert resp.status_code == 422
    assert db.mock_calls == []
