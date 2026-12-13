"""Schemas del wire de ``/v1/integrations/google-calendar`` (ADR-041 D7).

``GoogleCalendarStatusOut`` es el estado que devuelven los cuatro endpoints (menos el
``DELETE``, que responde 204). Nunca lleva el token, ni el mail ni el ``sub`` de la cuenta
de Google: el backend no los guarda (ADR-041 D2).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated

from pydantic import ConfigDict, Field

from app.enums import GoogleCalendarLinkStatus
from app.schemas.base import YnaraBaseModel


class GoogleCalendarConnectRequest(YnaraBaseModel):
    """Body de ``POST /v1/integrations/google-calendar``: el código de un solo uso de Google."""

    # strict=False no hace falta (es un str), pero se mantiene ``extra=forbid`` del base.
    model_config = ConfigDict(strict=True, extra="forbid")

    code: Annotated[str, Field(min_length=1, max_length=2048)]


class GoogleCalendarStatusOut(YnaraBaseModel):
    """Estado de la integración para la persona.

    - ``available``: el backend tiene ``GOOGLE_CLIENT_ID`` y ``GOOGLE_CLIENT_SECRET``.
    - ``connected``: hay una conexión que sigue sirviendo (``status`` ``connected`` o
      ``error``); ``false`` sin conexión o con ``status = revoked`` (hay que reconectar).
    - ``status``: ``null`` si no hay conexión.
    - ``last_synced_at``: ``null`` si todavía no terminó la primera sincronización.
    - ``imported_count``: eventos importados de Google que hay hoy en la agenda.
    """

    available: bool
    connected: bool
    status: GoogleCalendarLinkStatus | None
    last_synced_at: datetime | None
    imported_count: int
