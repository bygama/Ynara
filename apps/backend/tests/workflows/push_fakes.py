"""Fakes compartidos de los tests de los despachos de avisos (ADR-042)."""

from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from app.enums import DevicePlatform
from app.models.device_token import DeviceToken
from app.models.user import User
from app.services.notifications import DeliveryReport, PushMessage, WebPushTarget


class FakeNotifier:
    """Registra cada envío. Por default llega a todas; ``outcome`` cambia el reporte."""

    def __init__(
        self,
        outcome: Callable[[Sequence[WebPushTarget]], DeliveryReport] | None = None,
    ) -> None:
        self.calls: list[tuple[list[WebPushTarget], PushMessage]] = []
        self._outcome = outcome or (lambda targets: DeliveryReport(sent=len(targets)))

    async def send(
        self, *, targets: Sequence[WebPushTarget], message: PushMessage
    ) -> DeliveryReport:
        self.calls.append((list(targets), message))
        return self._outcome(targets)

    @property
    def messages(self) -> list[PushMessage]:
        return [message for _targets, message in self.calls]


async def seed_user(
    session: AsyncSession, *, time_zone: str = "UTC", preferences: dict[str, object] | None = None
) -> User:
    user = User(time_zone=time_zone, preferences=preferences or {})
    session.add(user)
    await session.flush()
    await session.refresh(user)
    return user


async def seed_web_subscription(
    session: AsyncSession, user_id: uuid.UUID, endpoint: str | None = None
) -> str:
    endpoint = endpoint or f"https://fcm.googleapis.com/fcm/send/{uuid.uuid4()}"
    session.add(
        DeviceToken(
            user_id=user_id,
            platform=DevicePlatform.WEB,
            token=endpoint,
            p256dh="clave-publica",
            auth="secreto",
        )
    )
    await session.flush()
    return endpoint
