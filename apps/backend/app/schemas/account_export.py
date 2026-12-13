"""Schemas del export completo de la cuenta: ``GET /v1/users/me/export``.

Envelope de presentación (no espeja una tabla): junta en un solo JSON descargable todo
lo que el backend guarda de la persona. Vive en su propio módulo, separado de
``schemas/memory.py`` (sagrado) y de ``schemas/memory_api.py``: la memoria entra tal
cual como un ``MemoryExport`` (el mismo contrato de ``GET /v1/memory/export``), sin
tocarlo.

Qué viaja y qué no (decisión de producto: tus datos son tuyos, pero el export no es un
volcado de credenciales):

- **Perfil**: ``UserOut``, que ya excluye ``password_hash`` e ``is_admin``.
- **Memoria**: las 3 capas descifradas (``MemoryExport``).
- **Sesiones de chat**: ``id``, ``mode``, ``started_at``, ``ended_at``.
- **Turnos crudos** que todavía existan, descifrados. Son un buffer transitorio: se
  borran al consolidar la sesión o 8 días después de su cierre, así que lo normal es
  que la lista venga corta o vacía. Sin ``updated_at`` (es la marca interna de
  idempotencia de la consolidación, no un dato de la persona).
- **Agenda, tareas y recordatorios**: los ``*Out`` del wire de cada dominio.
- **Google Calendar**: el estado de la conexión (``status``, ``last_synced_at``,
  ``connected_at``) o ``null``; nunca el token. Los eventos importados viajan en ``events``
  con ``source = "google"``.
- **Dispositivos**: ``id``, ``platform``, ``last_seen_at``. El ``token`` de push NO
  viaja: es una credencial de envío (el modelo lo trata así y nunca lo pone en URLs ni
  logs), y un archivo descargable termina en mails, nubes y carpetas compartidas. Para
  la persona no tiene valor; para un tercero, sí.

Fuera del export a propósito:

- ``audit_log``: el rastro de auditoría de cada mutación de memoria (operación, capa,
  modo, tool de origen, si era sensible, fecha y un digest sha256), sin el contenido.
  Es un registro del sistema sobre la memoria, que ya viaja completa en ``memory``.
- ``admin_audit``: lo que hace un operador en el panel interno, no datos de la
  persona.
- El estado efímero de Redis: blocklist de tokens y contadores de rate-limit.
- Los ``created_at`` / ``updated_at`` de sesiones, eventos, tareas, recordatorios y
  dispositivos: el export reusa los ``*Out`` del wire, que no los exponen. Una
  versión nueva del formato los puede sumar.
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from app.enums import DevicePlatform, GoogleCalendarLinkStatus, Mode, TurnRole
from app.schemas.base import YnaraBaseModel
from app.schemas.calendar_event import CalendarEventOut
from app.schemas.memory_api import MemoryExport
from app.schemas.reminder import ReminderOut
from app.schemas.task import TaskOut
from app.schemas.user import UserOut


class AccountSessionExport(YnaraBaseModel):
    """Una sesión de chat en el export: solo su ciclo de vida, sin contenido."""

    id: UUID
    mode: Mode
    started_at: datetime
    ended_at: datetime | None


class AccountTurnExport(YnaraBaseModel):
    """Un turno crudo todavía no purgado, con el ``content`` ya descifrado."""

    id: UUID
    session_id: UUID
    role: TurnRole
    content: str
    seq: int
    created_at: datetime


class AccountDeviceExport(YnaraBaseModel):
    """Un dispositivo registrado para push, SIN el ``token`` (credencial de envío)."""

    id: UUID
    platform: DevicePlatform
    last_seen_at: datetime


class AccountGoogleCalendarExport(YnaraBaseModel):
    """La conexión con Google Calendar en el export (ADR-041 D6), SIN el refresh token.

    Solo el estado: ``status``, ``last_synced_at`` y ``connected_at``. El token nunca sale del
    backend, ni siquiera en el archivo que baja la persona. ``last_error`` tampoco viaja (es
    un código interno de diagnóstico, no un dato de la persona).
    """

    status: GoogleCalendarLinkStatus
    last_synced_at: datetime | None
    connected_at: datetime


class AccountExport(YnaraBaseModel):
    """Export JSON versionado de ``GET /v1/users/me/export``: la cuenta completa.

    ``version`` es el formato de ESTE envelope (independiente del ``version`` del
    ``MemoryExport`` anidado); ``exported_at`` es ``datetime.now(UTC)`` del momento del
    export. Todas las listas vienen completas, sin paginar.
    """

    version: int
    exported_at: datetime
    profile: UserOut
    memory: MemoryExport
    sessions: list[AccountSessionExport]
    turns: list[AccountTurnExport]
    events: list[CalendarEventOut]
    tasks: list[TaskOut]
    reminders: list[ReminderOut]
    devices: list[AccountDeviceExport]
    # ``null`` si la persona nunca conectó Google Calendar (ADR-041). Cada evento de ``events``
    # lleva su ``source`` (``ynara`` o ``google``).
    google_calendar: AccountGoogleCalendarExport | None = None
