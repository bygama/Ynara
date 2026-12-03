"""Mandar mails: hoy solo el de recuperar la contraseña (ADR-034 D1).

El cliente real habla SMTP con ``smtplib`` (sin SDK) contra Gmail, con STARTTLS obligatorio
y timeout. Lo usa el worker, nunca el path de una request. No es un proveedor de IA, así
que vive acá y no en ``app/llm/clients/providers/``.

Regla #4 (ADR-034 D5): ni la dirección ni el contenido van a logs ni a excepciones. Los
errores de ``smtplib`` pueden traer la dirección en el mensaje (``SMTPRecipientsRefused``),
así que salen como ``MailSendError`` con solo el nombre del tipo, sin encadenar el
original. El debug de ``smtplib`` queda apagado.
"""

from __future__ import annotations

import smtplib
import ssl
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from typing import Protocol

from pydantic import SecretStr

from app.core.config import Settings

# Nombre que se ve como remitente.
_SENDER_NAME = "Ynara"


@dataclass(frozen=True)
class MailMessage:
    """Un mail de texto plano para una sola persona."""

    to: str
    subject: str
    body: str


class MailSendError(Exception):
    """No se pudo mandar. El mensaje es solo el tipo del error original, sin la dirección."""


class Mailer(Protocol):
    def send(self, message: MailMessage) -> None: ...


@dataclass
class FakeMailer:
    """Guarda los mails en memoria (dev y tests). No manda nada."""

    sent: list[MailMessage] = field(default_factory=list)

    def send(self, message: MailMessage) -> None:
        self.sent.append(message)


@dataclass(frozen=True)
class SmtpMailer:
    """SMTP con STARTTLS obligatorio y login (la contraseña de aplicación de Gmail)."""

    host: str
    port: int
    user: str
    password: SecretStr
    sender: str
    timeout_s: float

    def _build(self, message: MailMessage) -> EmailMessage:
        email = EmailMessage()
        email["From"] = formataddr((_SENDER_NAME, self.sender))
        email["To"] = message.to
        email["Subject"] = message.subject
        email["Message-ID"] = make_msgid(domain=self.sender.rsplit("@", 1)[-1])
        email["Date"] = formatdate(localtime=False)
        email.set_content(message.body)
        return email

    def send(self, message: MailMessage) -> None:
        sent = False
        try:
            email = self._build(message)
            with smtplib.SMTP(self.host, self.port, timeout=self.timeout_s) as smtp:
                smtp.set_debuglevel(0)
                smtp.ehlo()
                # Sin STARTTLS no se sigue: ``starttls`` levanta si el server no lo ofrece.
                smtp.starttls(context=ssl.create_default_context())
                smtp.ehlo()
                smtp.login(self.user, self.password.get_secret_value())
                smtp.send_message(email)
                sent = True
        except (smtplib.SMTPException, OSError, ValueError) as exc:
            if sent:
                # Falló el QUIT, pero el server ya aceptó el mail: salió.
                return
            # ``from None``: el original (con la dirección o la respuesta del server) no
            # viaja encadenado a los logs ni a Sentry.
            raise MailSendError(type(exc).__name__) from None


def build_mailer(settings: Settings) -> Mailer | None:
    """El cliente según ``MAIL_BACKEND``: ``None`` con ``off``."""
    if settings.mail_backend == "off":
        return None
    if settings.mail_backend == "fake":
        return FakeMailer()
    return SmtpMailer(
        host=settings.mail_smtp_host,
        port=settings.mail_smtp_port,
        user=settings.mail_smtp_user,
        password=settings.mail_smtp_password,
        sender=settings.mail_from,
        timeout_s=settings.mail_timeout_s,
    )


# ---------- Los mails de la recuperación ----------


def password_reset_code_mail(to: str, code: str, *, valid_minutes: int) -> MailMessage:
    """El mail con el código, ya formateado (``ABCD-2345``)."""
    return MailMessage(
        to=to,
        subject="Tu código para cambiar la contraseña de Ynara",
        body=(
            "Hola,\n\n"
            "Pediste cambiar la contraseña de tu cuenta de Ynara. Tu código es:\n\n"
            f"    {code}\n\n"
            f"Vale {valid_minutes} minutos y sirve una sola vez. Escribilo en la pantalla "
            "donde lo pediste y elegí tu contraseña nueva. Al cambiarla se cierran las "
            "sesiones abiertas.\n\n"
            "Si no lo pediste vos, ignorá este mail: tu contraseña no cambia.\n\n"
            "Ynara\n"
        ),
    )


def password_reset_google_mail(to: str) -> MailMessage:
    """Para una cuenta sin contraseña que entra con Google: no hay código que mandar."""
    return MailMessage(
        to=to,
        subject="Tu cuenta de Ynara entra con Google",
        body=(
            "Hola,\n\n"
            "Pediste cambiar la contraseña de tu cuenta de Ynara, pero esa cuenta no tiene "
            "contraseña: entra con Google. Tocá «Continuar con Google» en el inicio de "
            "sesión.\n\n"
            "Si no lo pediste vos, ignorá este mail.\n\n"
            "Ynara\n"
        ),
    )
