"""Task del mail de recuperar la contraseña (ADR-034 D2 y D5), sin DB ni red (UNIT).

La DB es un doble (``MagicMock``) que devuelve la cuenta; Redis es el
``InMemoryTokenStore`` y el mail, el ``FakeMailer``. Datos sintéticos.
"""

from __future__ import annotations

import logging
import re
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.core.token_store import PASSWORD_RESET_CUT_TTL_SECONDS, InMemoryTokenStore
from app.models.user import User
from app.services.mail import FakeMailer, MailMessage, MailSendError
from app.services.password_reset import (
    RESET_CODE_MAX_ATTEMPTS,
    RESET_CODE_TTL_SECONDS,
    normalize_reset_code,
)
from app.workers.celery_app import celery_app
from app.workflows import password_reset_mail as task_module
from app.workflows.password_reset_mail import (
    HIDDEN_ARGSREPR,
    ResetMailOutcome,
    _async_send_password_reset_mail,
    enqueue_password_reset_mail,
    send_password_reset_mail,
)

_EMAIL = "persona@ejemplo.com"
_NOW = datetime(2026, 12, 3, 12, 0, tzinfo=UTC)


def _user(**overrides: Any) -> User:
    fields: dict[str, Any] = {
        "id": uuid.uuid4(),
        "email": _EMAIL,
        "password_hash": "hash-de-relleno-no-credencial",
        "google_sub": None,
        "is_ephemeral": False,
        "is_admin": False,
        "session_epoch": 0,
        "created_at": _NOW,
        "updated_at": _NOW,
    }
    fields.update(overrides)
    return User(**fields)


def _code_in(body: str) -> str:
    """El código que trae el mail (``ABCD-2345``), normalizado como se guarda."""
    match = re.search(r"[A-Z0-9]{4}-[A-Z0-9]{4}", body)
    assert match is not None
    code = normalize_reset_code(match.group())
    assert code is not None
    return code


def _session(user: User | None) -> MagicMock:
    session = MagicMock()
    session.scalar = AsyncMock(return_value=user)
    return session


async def _send(
    user: User | None, *, admin_ids: frozenset[str] = frozenset(), email: str = _EMAIL
) -> tuple[ResetMailOutcome, FakeMailer, InMemoryTokenStore]:
    mailer = FakeMailer()
    store = InMemoryTokenStore()
    outcome = await _async_send_password_reset_mail(
        email,
        mailer=mailer,
        session=_session(user),
        store=store,
        admin_ids=admin_ids,
        requested_at_ms=1,
    )
    return outcome, mailer, store


async def test_con_contrasena_genera_el_codigo_y_lo_manda() -> None:
    user = _user()

    outcome, mailer, store = await _send(user)

    assert outcome is ResetMailOutcome.CODE_SENT
    (message,) = mailer.sent
    assert message.to == _EMAIL
    # El código del mail es el que quedó guardado (su hash) para esa cuenta.
    assert await store.consume_password_reset_code(
        str(user.id), _code_in(message.body), max_attempts=RESET_CODE_MAX_ATTEMPTS
    )


async def test_cada_pedido_reemplaza_el_codigo_anterior() -> None:
    user = _user()
    mailer = FakeMailer()
    store = InMemoryTokenStore()
    for _ in range(2):
        await _async_send_password_reset_mail(
            _EMAIL,
            mailer=mailer,
            session=_session(user),
            store=store,
            admin_ids=frozenset(),
            requested_at_ms=1,
        )

    first, second = (_code_in(m.body) for m in mailer.sent)
    assert first != second
    assert not await store.consume_password_reset_code(str(user.id), first, max_attempts=5)
    assert await store.consume_password_reset_code(str(user.id), second, max_attempts=5)


async def test_uno_pedido_antes_de_cambiar_la_contrasena_no_se_manda() -> None:
    user, mailer, store = _user(), FakeMailer(), InMemoryTokenStore()
    before = int(time.time() * 1000)
    await store.drop_password_reset_code(str(user.id))  # cambió la contraseña

    async def send(requested_at_ms: int) -> ResetMailOutcome:
        return await _async_send_password_reset_mail(
            _EMAIL,
            mailer=mailer,
            session=_session(user),
            store=store,
            admin_ids=frozenset(),
            requested_at_ms=requested_at_ms,
        )

    assert await send(before) is ResetMailOutcome.NOTHING_SENT
    assert mailer.sent == []
    assert store._reset_codes == {}
    assert await send(before + 60_000) is ResetMailOutcome.CODE_SENT


def test_el_corte_dura_mas_que_un_pedido_en_la_cola() -> None:
    assert PASSWORD_RESET_CUT_TTL_SECONDS > RESET_CODE_TTL_SECONDS


async def test_sin_contrasena_y_con_google_avisa_que_entra_con_google() -> None:
    user = _user(password_hash=None, google_sub="sub-sintetico")

    outcome, mailer, store = await _send(user)

    assert outcome is ResetMailOutcome.GOOGLE_NOTICE_SENT
    (message,) = mailer.sent
    assert "Google" in message.body
    assert store._reset_codes == {}


@pytest.mark.parametrize("caso", ["desconocido", "admin", "admin_bootstrap", "efimera", "nada"])
async def test_no_manda_nada(caso: str) -> None:
    user: User | None = _user()
    admin_ids: frozenset[str] = frozenset()
    if caso == "desconocido":
        user = None
    elif caso == "admin":
        user = _user(is_admin=True)
    elif caso == "admin_bootstrap":
        assert user is not None
        admin_ids = frozenset({str(user.id)})
    elif caso == "efimera":
        user = _user(is_ephemeral=True)
    else:
        user = _user(password_hash=None, google_sub=None)

    outcome, mailer, store = await _send(user, admin_ids=admin_ids)

    assert outcome is ResetMailOutcome.NOTHING_SENT
    assert mailer.sent == []
    assert store._reset_codes == {}


def test_se_encola_sin_el_mail_en_los_repr(monkeypatch: pytest.MonkeyPatch) -> None:
    apply_async = MagicMock()
    monkeypatch.setattr(send_password_reset_mail, "apply_async", apply_async)

    before = int(time.time() * 1000)
    enqueue_password_reset_mail(_EMAIL)

    options = apply_async.call_args.kwargs
    email, requested_at_ms = options["args"]
    assert email == _EMAIL
    assert before <= requested_at_ms <= time.time() * 1000
    assert options["expires"] == RESET_CODE_TTL_SECONDS
    # El mensaje que llega al broker, armado por Celery con esas opciones.
    message = celery_app.amqp.as_task_v2("id-de-prueba", send_password_reset_mail.name, **options)
    headers = message.headers
    assert headers["argsrepr"] == HIDDEN_ARGSREPR
    assert headers["kwargsrepr"] == "{}"
    assert headers["expires"]
    # El worker loguea ``argsrepr or repr(args)``: tiene que quedar el texto fijo.
    logged = headers["argsrepr"] or repr(options["args"])
    assert _EMAIL not in logged
    assert _EMAIL not in headers["kwargsrepr"]


def test_la_task_no_guarda_resultado() -> None:
    assert send_password_reset_mail.ignore_result is True


def test_una_falla_se_loguea_sin_el_mail(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def _boom(email: str, requested_at_ms: int, settings: object) -> ResetMailOutcome:
        raise RuntimeError(f"no se pudo mandar a {email}")

    monkeypatch.setattr(task_module, "_run", _boom)
    with caplog.at_level(logging.INFO, logger=task_module.__name__):
        send_password_reset_mail.run(_EMAIL)

    assert "RuntimeError" in caplog.text
    assert _EMAIL not in caplog.text


class _BrokenMailer:
    def send(self, message: MailMessage) -> None:
        raise MailSendError("SMTPAuthenticationError")


async def test_si_no_sale_el_mail_loguea_el_id_sin_la_direccion(
    caplog: pytest.LogCaptureFixture,
) -> None:
    user = _user()

    with caplog.at_level(logging.INFO, logger=task_module.__name__):
        outcome = await _async_send_password_reset_mail(
            _EMAIL,
            mailer=_BrokenMailer(),
            session=_session(user),
            store=InMemoryTokenStore(),
            admin_ids=frozenset(),
            requested_at_ms=1,
        )

    assert outcome is ResetMailOutcome.MAIL_FAILED
    assert "SMTPAuthenticationError" in caplog.text
    assert str(user.id) in caplog.text
    assert _EMAIL not in caplog.text


async def test_la_sesion_se_cierra_antes_de_mandar(monkeypatch: pytest.MonkeyPatch) -> None:
    user = _user()
    events: list[str] = []

    @asynccontextmanager
    async def _worker_session(_settings: object) -> AsyncIterator[MagicMock]:
        events.append("abre")
        yield _session(user)
        events.append("cierra")

    class _Mailer:
        def send(self, message: MailMessage) -> None:
            events.append("manda")

    redis = MagicMock()
    redis.aclose = AsyncMock()
    monkeypatch.setattr(task_module, "worker_session", _worker_session)
    monkeypatch.setattr(task_module, "build_mailer", lambda _s: _Mailer())
    monkeypatch.setattr(task_module.aioredis, "from_url", lambda _url: redis)
    monkeypatch.setattr(task_module, "RedisTokenStore", lambda _r: InMemoryTokenStore())
    settings = MagicMock(admin_bootstrap_ids=[], redis_url="redis://sin-red")

    outcome = await task_module._run(_EMAIL, 1, settings)

    assert outcome is ResetMailOutcome.CODE_SENT
    assert events == ["abre", "cierra", "manda"]
    redis.aclose.assert_awaited_once()


async def test_con_el_mail_apagado_avisa_y_no_busca_la_cuenta(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    opened = MagicMock()
    monkeypatch.setattr(task_module, "worker_session", opened)
    monkeypatch.setattr(task_module, "build_mailer", lambda _s: None)

    with caplog.at_level(logging.WARNING, logger=task_module.__name__):
        outcome = await task_module._run(_EMAIL, 1, MagicMock())

    assert outcome is ResetMailOutcome.NOTHING_SENT
    assert "MAIL_BACKEND=off" in caplog.text
    opened.assert_not_called()


async def test_un_admin_de_arranque_no_recibe_nada_por_el_camino_real(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = _user()
    mailer = FakeMailer()

    @asynccontextmanager
    async def _worker_session(_settings: object) -> AsyncIterator[MagicMock]:
        yield _session(user)

    monkeypatch.setattr(task_module, "worker_session", _worker_session)
    monkeypatch.setattr(task_module, "build_mailer", lambda _s: mailer)
    settings = MagicMock(admin_bootstrap_ids=[str(user.id)], redis_url="redis://sin-red")

    outcome = await task_module._run(_EMAIL, 1, settings)

    assert outcome is ResetMailOutcome.NOTHING_SENT
    assert mailer.sent == []
