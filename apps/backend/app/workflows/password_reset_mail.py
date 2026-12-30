"""Mandar el mail de recuperar la contraseña (ADR-034 D2).

``POST /v1/auth/password/forgot`` solo encola esta task, sin buscar la cuenta: así la
respuesta es la misma y tarda lo mismo haya o no una cuenta. Acá se decide:

- **Con contraseña, no admin ni efímera:** genera el código, guarda su hash en Redis y
  manda el mail con el código. El código nace en el worker: nunca pasa por el broker.
- **Sin contraseña y con Google:** manda un mail que dice que esa cuenta entra con Google.
- **Admin, efímera o mail desconocido:** no manda nada.
- **La contraseña cambió después de pedirlo:** tampoco. El pedido viaja con su hora y se
  compara con la del último cambio, que está en Redis: la request no busca la cuenta, así que
  no puede mandar nada de ella.

Regla #4 (ADR-034 D5): la task se encola con un ``argsrepr`` fijo (``('<oculto>',)``) y
sin guardar resultado, así el mail no aparece en los logs ni en los eventos de Celery.
Tiene que ser un texto no vacío: con uno vacío Celery cae a ``repr(args)`` y loguea el
mail. Se loguea solo el desenlace (un enum), el tipo de la excepción y, si falla el envío,
el id de la cuenta. La sesión de DB se cierra antes de hablar con el servidor de mail.
At-most-once, como el resto de las tasks: si falla, la persona pide otro código, y la task
vence a los 30 minutos (lo que dura un código) si nadie la tomó.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from enum import StrEnum

import redis.asyncio as aioredis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.token_store import RedisTokenStore, TokenStore
from app.models.user import User
from app.services.auth import normalize_email
from app.services.mail import (
    Mailer,
    MailSendError,
    build_mailer,
    password_reset_code_mail,
    password_reset_google_mail,
)
from app.services.password_reset import (
    RESET_CODE_TTL_SECONDS,
    format_reset_code,
    generate_reset_code,
)
from app.workers.celery_app import celery_app
from app.workflows._engine import worker_session

logger = logging.getLogger(__name__)


class ResetMailOutcome(StrEnum):
    CODE_SENT = "code_sent"
    GOOGLE_NOTICE_SENT = "google_notice_sent"
    NOTHING_SENT = "nothing_sent"
    MAIL_FAILED = "mail_failed"


class RecipientKind(StrEnum):
    PASSWORD = "password"  # noqa: S105 (es el tipo de cuenta, no una credencial)
    GOOGLE = "google"


@dataclass(frozen=True, slots=True)
class Recipient:
    """A quién mandarle qué. Se arma con la sesión abierta y se usa ya cerrada."""

    user_id: str
    email: str
    kind: RecipientKind


async def _find_recipient(
    session: AsyncSession, email: str, *, admin_ids: frozenset[str]
) -> Recipient | None:
    """La cuenta que recibe un mail, o ``None`` si no le corresponde ninguno."""
    user = await session.scalar(select(User).where(User.email == normalize_email(email)))
    if user is None or user.is_ephemeral or user.is_admin or str(user.id) in admin_ids:
        return None
    if user.password_hash is not None:
        return Recipient(str(user.id), user.email, RecipientKind.PASSWORD)
    if user.google_sub is not None:
        return Recipient(str(user.id), user.email, RecipientKind.GOOGLE)
    return None


async def _deliver(
    recipient: Recipient, *, mailer: Mailer, store: TokenStore, requested_at_ms: int
) -> ResetMailOutcome:
    """Manda el mail que le toca. Un fallo del envío se loguea con el id, sin la dirección."""
    if recipient.kind is RecipientKind.PASSWORD:
        code = generate_reset_code()
        # Primero el código, después el mail: si el envío falla, el código vence solo.
        if not await store.put_password_reset_code(
            recipient.user_id,
            code,
            ttl_seconds=RESET_CODE_TTL_SECONDS,
            requested_at_ms=requested_at_ms,
        ):
            return ResetMailOutcome.NOTHING_SENT
        message = password_reset_code_mail(
            recipient.email, format_reset_code(code), valid_minutes=RESET_CODE_TTL_SECONDS // 60
        )
        sent = ResetMailOutcome.CODE_SENT
    else:
        message = password_reset_google_mail(recipient.email)
        sent = ResetMailOutcome.GOOGLE_NOTICE_SENT
    try:
        mailer.send(message)
    except MailSendError as exc:
        logger.error(
            "send_password_reset_mail: no salió el mail: %s user_id=%s", exc, recipient.user_id
        )
        return ResetMailOutcome.MAIL_FAILED
    return sent


async def _async_send_password_reset_mail(
    email: str,
    *,
    mailer: Mailer,
    session: AsyncSession,
    store: TokenStore,
    admin_ids: frozenset[str],
    requested_at_ms: int,
) -> ResetMailOutcome:
    """Busca la cuenta y manda. Las dependencias vienen por argumento (tests)."""
    recipient = await _find_recipient(session, email, admin_ids=admin_ids)
    if recipient is None:
        return ResetMailOutcome.NOTHING_SENT
    return await _deliver(recipient, mailer=mailer, store=store, requested_at_ms=requested_at_ms)


async def _run(email: str, requested_at_ms: int, settings: Settings) -> ResetMailOutcome:
    mailer = build_mailer(settings)
    if mailer is None:
        # MAIL_BACKEND=off: el endpoint ya no encola, pero una task vieja puede quedar.
        logger.warning("send_password_reset_mail: MAIL_BACKEND=off, no se manda nada")
        return ResetMailOutcome.NOTHING_SENT
    async with worker_session(settings) as session:
        recipient = await _find_recipient(
            session, email, admin_ids=frozenset(settings.admin_bootstrap_ids)
        )
    # La sesión ya se cerró: el SMTP puede tardar hasta MAIL_TIMEOUT_S sin tener una conexión.
    if recipient is None:
        return ResetMailOutcome.NOTHING_SENT
    redis = aioredis.from_url(settings.redis_url)
    try:
        return await _deliver(
            recipient,
            mailer=mailer,
            store=RedisTokenStore(redis),
            requested_at_ms=requested_at_ms,
        )
    finally:
        await redis.aclose()


@celery_app.task(bind=True, name="workflows.send_password_reset_mail", ignore_result=True)
def send_password_reset_mail(
    self,  # bind=True, self no se usa
    email: str,
    requested_at_ms: int = 0,
) -> None:
    """Task Celery: el mail de recuperar la contraseña. Nunca tumba el worker.

    Sin ``requested_at_ms`` (encolada por una versión anterior) vale como la más vieja.
    """
    try:
        outcome = asyncio.run(_run(email, requested_at_ms, get_settings()))
        logger.info("send_password_reset_mail: outcome=%s", outcome)
    except Exception as exc:
        # regla #4: logger.error (no logger.exception): el traceback podría traer el mail.
        logger.error(
            "send_password_reset_mail: fallo: %s (sin datos de usuario)", type(exc).__name__
        )


# Lo que Celery muestra en vez de los argumentos. No vacío: con "" cae a repr(args).
HIDDEN_ARGSREPR = "('<oculto>',)"


def enqueue_password_reset_mail(email: str) -> None:
    """Encola la task sin que el mail quede en los logs ni en los eventos de Celery."""
    send_password_reset_mail.apply_async(
        args=[email, int(time.time() * 1000)],
        argsrepr=HIDDEN_ARGSREPR,
        kwargsrepr="{}",
        expires=RESET_CODE_TTL_SECONDS,
    )
