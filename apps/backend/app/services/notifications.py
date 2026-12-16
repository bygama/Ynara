"""Entrega de avisos por Web Push: el mensaje, el Protocol y sus dos implementaciones.

- ``PushMessage``: lo que ve la persona (``title``, ``body``, ``url``, ``tag``, el contrato
  con el service worker de la web) más ``ttl`` y ``urgency`` para el servicio de push.
- ``NotificationDelivery``: el Protocol que usan los despachos (``app/workflows/``) y
  ``POST /v1/push/test``. Recibe las suscripciones y el mensaje y devuelve un
  ``DeliveryReport`` con los conteos y los endpoints que hay que borrar.
- ``WebPushDelivery``: Web Push real (ADR-042) sobre ``WebPushSender``.
- ``NoopNotificationDelivery``: sin claves VAPID no se manda nada (``sent=0``).

``open_notifier(settings)`` arma la implementación activa con su ``httpx.AsyncClient`` y lo
cierra al salir.

Privacidad (regla 4a): se loguean solo conteos. Nunca el texto del aviso ni los endpoints.
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Literal, Protocol, runtime_checkable

import httpx

from app.core.config import Settings
from app.integrations.web_push import PUSH_TIMEOUT, PushOutcome, WebPushSender

logger = logging.getLogger(__name__)

__all__ = [
    "BODY_MAX_CHARS",
    "DeliveryReport",
    "NoopNotificationDelivery",
    "NotificationDelivery",
    "PushAction",
    "PushMessage",
    "WebPushDelivery",
    "WebPushTarget",
    "clip",
    "open_notifier",
]

# Contrato con la web: el cuerpo del aviso mide 160 caracteres como mucho.
BODY_MAX_CHARS = 160
TITLE_MAX_CHARS = 80


def clip(text: str, limit: int) -> str:
    """``text`` en una línea y con «…» si pasa de ``limit`` caracteres."""
    flat = " ".join(text.split())
    if len(flat) <= limit:
        return flat
    return flat[: limit - 1].rstrip() + "…"


@dataclass(frozen=True)
class PushAction:
    """Un botón del aviso: ``action`` es lo que el service worker manda a
    ``POST /v1/push/actions``; ``title``, lo que lee la persona."""

    action: str
    title: str


@dataclass(frozen=True)
class PushMessage:
    """Un aviso. ``title`` y ``body`` se recortan al construirlo.

    ``actions`` y ``action_token`` (los botones de un recordatorio) van solo dentro del
    payload cifrado. El token es una credencial de un solo uso: queda afuera del ``repr``
    para que un log o un traceback no lo arrastren.
    """

    title: str
    body: str
    url: str
    tag: str
    ttl: int = 3600
    urgency: Literal["very-low", "low", "normal", "high"] = "normal"
    actions: tuple[PushAction, ...] = ()
    action_token: str | None = field(default=None, repr=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "title", clip(self.title, TITLE_MAX_CHARS))
        object.__setattr__(self, "body", clip(self.body, BODY_MAX_CHARS))

    def payload(self) -> bytes:
        """El JSON que descifra el service worker."""
        data: dict[str, object] = {
            "title": self.title,
            "body": self.body,
            "url": self.url,
            "tag": self.tag,
        }
        if self.actions:
            data["actions"] = [{"action": a.action, "title": a.title} for a in self.actions]
        if self.action_token is not None:
            data["action_token"] = self.action_token
        return json.dumps(data, ensure_ascii=False).encode("utf-8")


@dataclass(frozen=True)
class WebPushTarget:
    """Una suscripción de Web Push: el endpoint y sus claves (base64url)."""

    endpoint: str
    p256dh: str
    auth: str


@dataclass
class DeliveryReport:
    """Resultado de mandar un aviso a las suscripciones de una persona."""

    sent: int = 0
    retry: int = 0
    failed: int = 0
    gone: list[str] = field(default_factory=list)

    @property
    def only_transient_failures(self) -> bool:
        """No llegó a ningún lado, pero algún envío vale la pena reintentar."""
        return self.sent == 0 and self.retry > 0


@runtime_checkable
class NotificationDelivery(Protocol):
    """Contrato de entrega. Una implementación nunca loguea el mensaje ni los endpoints."""

    async def send(
        self, *, targets: Sequence[WebPushTarget], message: PushMessage
    ) -> DeliveryReport:
        """Manda ``message`` a ``targets``."""
        ...


class NoopNotificationDelivery:
    """Sin claves VAPID: no manda nada y lo dice con ``sent=0``."""

    async def send(
        self, *, targets: Sequence[WebPushTarget], message: PushMessage
    ) -> DeliveryReport:
        _ = message
        logger.info("notifications noop: targets=%d (sin VAPID)", len(targets))
        return DeliveryReport()


class WebPushDelivery:
    """Web Push real: un pedido por suscripción, de a uno (una persona tiene pocas)."""

    def __init__(self, sender: WebPushSender) -> None:
        self._sender = sender

    async def send(
        self, *, targets: Sequence[WebPushTarget], message: PushMessage
    ) -> DeliveryReport:
        report = DeliveryReport()
        payload = message.payload()
        for target in targets:
            try:
                outcome = await self._sender.send(
                    endpoint=target.endpoint,
                    p256dh=target.p256dh,
                    auth=target.auth,
                    payload=payload,
                    tag=message.tag,
                    ttl=message.ttl,
                    urgency=message.urgency,
                )
            except Exception as exc:
                # Un envío roto no corta los demás (regla 4a: solo el tipo).
                logger.warning("web push: fallo inesperado: %s", type(exc).__name__)
                outcome = PushOutcome.FAILED
            if outcome is PushOutcome.SENT:
                report.sent += 1
            elif outcome is PushOutcome.GONE:
                report.gone.append(target.endpoint)
            elif outcome is PushOutcome.RETRY:
                report.retry += 1
            else:
                report.failed += 1
        return report


@asynccontextmanager
async def open_notifier(settings: Settings) -> AsyncIterator[NotificationDelivery]:
    """La entrega activa: Web Push si hay claves VAPID, si no el noop."""
    if not settings.push_available:
        yield NoopNotificationDelivery()
        return
    async with httpx.AsyncClient(timeout=PUSH_TIMEOUT, follow_redirects=False) as client:
        sender = WebPushSender(
            client,
            private_key=settings.vapid_private_key.get_secret_value(),
            subject=settings.vapid_subject,
        )
        yield WebPushDelivery(sender)
