"""Schemas de ``GET /v1/admin/people``: las cuentas, con su actividad y su costo.

Es la única respuesta del panel con datos que identifican a una persona: el nombre y el
mail tapado (``so•••@gmail.com``), aprobados para esta lista (enmienda de ADR-017). El
mail entero no tiene campo acá. Nada de contenido de charlas ni de memoria.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from app.schemas.base import YnaraBaseModel
from app.services.plans import Plan

SignInMethod = Literal["password", "google"]


class AdminPersonRow(YnaraBaseModel):
    """Una cuenta. ``chats``, ``active_days`` y el costo son del rango pedido.

    Si ``display_name`` revela un mail, sale tapado o el nombre va en ``None``.
    ``last_chat_at`` es de siempre: lo más nuevo entre el inicio y el cierre de sus
    sesiones y su último turno guardado. ``cost_micros`` (1 USD = 1.000.000) es solo lo
    guardado; ``cost_incomplete`` avisa que hubo llamadas estimadas o sin costo.
    """

    user_id: UUID
    display_name: str | None
    email_masked: str | None
    joined_at: datetime
    last_chat_at: datetime | None
    sign_in: list[SignInMethod]
    onboarding_completed: bool
    is_team: bool
    plan: Plan
    premium_until: datetime | None
    chats: int
    active_days: int
    cost_micros: int
    cost_incomplete: bool


class AdminPeoplePage(YnaraBaseModel):
    """Respuesta de ``GET /v1/admin/people``. ``total`` son todas las cuentas."""

    total: int
    items: list[AdminPersonRow]
