"""Cliente de mail (ADR-034 D1 y D5): SMTP con STARTTLS, errores sin la dirección, config.

El SMTP es un doble de ``smtplib.SMTP``: no sale nada a la red. Datos sintéticos.
"""

from __future__ import annotations

import json
import smtplib
import ssl
from typing import Any, ClassVar

import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import Settings
from app.services import mail as mail_module
from app.services.mail import (
    FakeMailer,
    MailMessage,
    MailSendError,
    SmtpMailer,
    build_mailer,
    password_reset_code_mail,
    password_reset_google_mail,
)

_TO = "persona@ejemplo.com"
_APP_PASSWORD = "abcd efgh ijkl mnop"  # sintética, con los espacios con que la muestra Google


def _settings(**overrides: object) -> Settings:
    kwargs: dict[str, object] = {
        "_env_file": None,
        "DATABASE_URL": "postgresql://test:test@localhost/test",
        "REDIS_URL": "redis://localhost:6379/0",
        "JWT_SECRET": "x" * 40,
    }
    kwargs.update(overrides)
    return Settings(**kwargs)  # type: ignore[arg-type]


_SMTP_OK: dict[str, object] = {
    "MAIL_BACKEND": "smtp",
    "MAIL_SMTP_USER": "ynara.app@gmail.com",
    "MAIL_SMTP_PASSWORD": _APP_PASSWORD,
    "MAIL_FROM": "ynara.app@gmail.com",
}


class _FakeSmtp:
    """Doble de ``smtplib.SMTP`` que anota las llamadas en orden."""

    instances: ClassVar[list[_FakeSmtp]] = []
    fail_on: ClassVar[str | None] = None
    fail_with: ClassVar[Exception | None] = None

    def __init__(self, host: str, port: int, timeout: float) -> None:
        self.args = (host, port, timeout)
        self.calls: list[tuple[str, Any]] = []
        _FakeSmtp.instances.append(self)

    def __enter__(self) -> _FakeSmtp:
        return self

    def __exit__(self, *exc: object) -> None:
        self._call("quit")

    def _call(self, name: str, value: Any = None) -> None:
        self.calls.append((name, value))
        if _FakeSmtp.fail_on == name:
            if _FakeSmtp.fail_with is not None:
                raise _FakeSmtp.fail_with
            raise smtplib.SMTPRecipientsRefused({_TO: (550, b"no existe " + _TO.encode())})

    def set_debuglevel(self, level: int) -> None:
        self._call("debug", level)

    def ehlo(self) -> None:
        self._call("ehlo")

    def starttls(self, context: Any) -> None:
        self._call("starttls", context)

    def login(self, user: str, password: str) -> None:
        self._call("login", (user, password))

    def send_message(self, message: Any) -> None:
        self._call("send", message)


@pytest.fixture
def fake_smtp(monkeypatch: pytest.MonkeyPatch) -> type[_FakeSmtp]:
    _FakeSmtp.instances = []
    _FakeSmtp.fail_on = None
    _FakeSmtp.fail_with = None
    monkeypatch.setattr(mail_module.smtplib, "SMTP", _FakeSmtp)
    return _FakeSmtp


def _smtp_mailer() -> SmtpMailer:
    mailer = build_mailer(_settings(**_SMTP_OK))
    assert isinstance(mailer, SmtpMailer)
    return mailer


def test_smtp_starttls_antes_del_login_y_manda(fake_smtp: type[_FakeSmtp]) -> None:
    _smtp_mailer().send(MailMessage(to=_TO, subject="Asunto", body="Cuerpo"))

    (smtp,) = fake_smtp.instances
    assert smtp.args == ("smtp.gmail.com", 587, 10.0)
    names = [name for name, _ in smtp.calls]
    assert names == ["debug", "ehlo", "starttls", "ehlo", "login", "send", "quit"]
    assert ("debug", 0) in smtp.calls
    # La contraseña de aplicación llega sin los espacios con que la muestra Google.
    assert ("login", ("ynara.app@gmail.com", "abcdefghijklmnop")) in smtp.calls
    sent = smtp.calls[5][1]
    assert sent["To"] == _TO
    assert sent["From"] == "Ynara <ynara.app@gmail.com>"
    assert sent["Subject"] == "Asunto"
    assert sent["Date"]
    assert sent["Message-ID"].endswith("@gmail.com>")
    assert sent.get_content().strip() == "Cuerpo"


def test_el_starttls_verifica_el_certificado_y_el_host(fake_smtp: type[_FakeSmtp]) -> None:
    _smtp_mailer().send(MailMessage(to=_TO, subject="Asunto", body="Cuerpo"))

    context = dict(fake_smtp.instances[0].calls)["starttls"]
    assert isinstance(context, ssl.SSLContext)
    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True


@pytest.mark.parametrize(
    ("error", "name"),
    [
        (
            smtplib.SMTPNotSupportedError("STARTTLS extension not supported"),
            "SMTPNotSupportedError",
        ),
        (ssl.SSLCertVerificationError("certificate verify failed"), "SSLCertVerificationError"),
    ],
)
def test_sin_tls_no_hay_login(fake_smtp: type[_FakeSmtp], error: Exception, name: str) -> None:
    fake_smtp.fail_on = "starttls"
    fake_smtp.fail_with = error

    with pytest.raises(MailSendError) as info:
        _smtp_mailer().send(MailMessage(to=_TO, subject="Asunto", body="Cuerpo"))

    assert str(info.value) == name
    # La contraseña nunca viaja por una conexión sin cifrar.
    names = [step for step, _ in fake_smtp.instances[0].calls]
    assert "login" not in names
    assert "send" not in names


@pytest.mark.parametrize("step", ["starttls", "login", "send"])
def test_un_error_de_smtp_sale_sin_la_direccion(fake_smtp: type[_FakeSmtp], step: str) -> None:
    fake_smtp.fail_on = step

    with pytest.raises(MailSendError) as info:
        _smtp_mailer().send(MailMessage(to=_TO, subject="Asunto", body="Cuerpo"))

    assert str(info.value) == "SMTPRecipientsRefused"
    assert _TO not in repr(info.value)
    # El original no viaja encadenado (traería la dirección a Sentry).
    assert info.value.__cause__ is None
    assert info.value.__suppress_context__ is True
    # Si falla antes de mandar, no se mandó nada.
    if step != "send":
        assert "send" not in [name for name, _ in fake_smtp.instances[0].calls]


def test_si_falla_el_quit_despues_de_mandar_el_mail_salio(fake_smtp: type[_FakeSmtp]) -> None:
    fake_smtp.fail_on = "quit"

    _smtp_mailer().send(MailMessage(to=_TO, subject="Asunto", body="Cuerpo"))

    assert "send" in [name for name, _ in fake_smtp.instances[0].calls]


def test_un_error_de_red_tambien_sale_como_mail_send_error(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*_args: object, **_kwargs: object) -> None:
        raise ConnectionRefusedError("smtp.gmail.com:587")

    monkeypatch.setattr(mail_module.smtplib, "SMTP", _refuse)
    with pytest.raises(MailSendError, match=r"^ConnectionRefusedError$"):
        _smtp_mailer().send(MailMessage(to=_TO, subject="Asunto", body="Cuerpo"))


def test_build_mailer_por_backend() -> None:
    assert build_mailer(_settings()) is None  # default: off
    assert isinstance(build_mailer(_settings(MAIL_BACKEND="fake")), FakeMailer)
    assert isinstance(build_mailer(_settings(**_SMTP_OK)), SmtpMailer)


def test_fake_guarda_los_mails() -> None:
    fake = FakeMailer()
    message = MailMessage(to=_TO, subject="Asunto", body="Cuerpo")
    fake.send(message)
    assert fake.sent == [message]


# ---------- config ----------


@pytest.mark.parametrize(
    "missing", ["MAIL_SMTP_USER", "MAIL_SMTP_PASSWORD", "MAIL_FROM", "MAIL_SMTP_HOST"]
)
def test_smtp_sin_lo_que_necesita_no_arranca(missing: str) -> None:
    with pytest.raises(ValidationError) as info:
        _settings(**{**_SMTP_OK, missing: "  "})
    assert missing in str(info.value)
    # El error nombra la variable, nunca un valor.
    assert "abcd" not in str(info.value)


@pytest.mark.parametrize(
    "sender", ["Ynara <ynara.app@gmail.com>", "ynara.app", "ynara app@gmail.com", "a@b"]
)
def test_mail_from_es_solo_una_direccion(sender: str) -> None:
    with pytest.raises(ValidationError) as info:
        _settings(**{**_SMTP_OK, "MAIL_FROM": sender})
    assert "MAIL_FROM" in str(info.value)


def test_el_timeout_del_smtp_tiene_tope() -> None:
    assert _settings(MAIL_TIMEOUT_S="12").mail_timeout_s == 12
    with pytest.raises(ValidationError, match="MAIL_TIMEOUT_S"):
        _settings(MAIL_TIMEOUT_S="13")


def test_production_no_arranca_con_el_mail_fake() -> None:
    prod: dict[str, object] = {
        "environment": "production",
        "MEMORY_ENCRYPTION_MASTER_KEY": "k" * 44,
        "cors_origins": ["https://app.ynara.com"],
        "LLM_BACKEND": "api",
        "LLM_PROVIDERS": json.dumps(
            [
                {
                    "name": "principal",
                    "base_url": "https://api.proveedor.test/v1",
                    "models": {"conversacional": "org/chat", "agente": "org/agent"},
                }
            ]
        ),
        "llm_api_keys": {"principal": "sk-test-principal"},
        "EMBEDDING_BACKEND": "api",
        "EMBEDDING_BASE_URL": "https://api.embeddings.test/v1",
        "EMBEDDING_API_KEY": "sk-test-embeddings",
        "VOICE_STT_BACKEND": "off",
        "VOICE_TTS_BACKEND": "off",
    }
    assert _settings(**prod).mail_backend == "off"
    assert _settings(**prod, **_SMTP_OK).mail_backend == "smtp"
    with pytest.raises(ValidationError, match="MAIL_BACKEND=fake"):
        _settings(**prod, MAIL_BACKEND="fake")


def test_la_contrasena_no_se_ve_en_el_repr() -> None:
    settings = _settings(**_SMTP_OK)
    assert isinstance(settings.mail_smtp_password, SecretStr)
    assert "abcd" not in repr(settings)


# ---------- los mails ----------


def test_el_mail_del_codigo_lo_trae_en_el_cuerpo_y_no_en_el_asunto() -> None:
    message = password_reset_code_mail(_TO, "ABCD-2345", valid_minutes=30)
    assert message.to == _TO
    assert "ABCD-2345" in message.body
    assert "30 minutos" in message.body
    # El asunto se ve en las notificaciones del teléfono bloqueado.
    assert "ABCD" not in message.subject


def test_el_mail_de_google_no_trae_codigo() -> None:
    message = password_reset_google_mail(_TO)
    assert "Google" in message.body
    assert "código" not in message.body
