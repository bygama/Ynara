"""Las cuentas del panel admin, con su actividad y su costo en el rango pedido.

Privacidad (regla #4): es la única vista del panel con nombre y mail, y el mail sale
tapado (``mask_email``; enmienda de ADR-017), también si alguien lo puso de nombre
(``safe_display_name``). El entero no llega al schema ni a un log. De la contraseña y de
Google se lee solo si existen, y de los turnos solo su hora: nunca el contenido. Cada
lectura queda en ``admin_audit`` (``people.list``), sin datos de las personas.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Collection
from uuid import UUID

from sqlalchemy import Row, Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.admin_audit import AdminAudit
from app.models.conversation_turn import ConversationTurn
from app.models.session import ChatSession
from app.models.user import User
from app.schemas.admin_people import AdminPeoplePage, AdminPersonRow, SignInMethod
from app.services.admin_range import RangeWindow, local_day, range_window
from app.services.plans import effective_plan
from app.services.usage import (
    DailyUsageRow,
    LlmUsageStore,
    unknown_call_tokens,
    usage_cost,
    usage_day,
)

# Algo con forma de mail adentro de un nombre.
_EMAIL_IN_TEXT = re.compile(r"[^\s@]+@[^\s@]+")
# Un mail escrito con palabras. "Arroba" también es un apellido: solo con algo a cada lado.
_SPELLED_AT = re.compile(r"[(\[{]\s*at\s*[)\]}]|\S\s*arroba\s*\S", re.IGNORECASE)


def mask_email(email: str | None) -> str | None:
    """``sofia@gmail.com`` -> ``so•••@gmail.com``; el dominio queda a la vista.

    Con 3 letras en la parte local muestra 1 y con 1 o 2, ninguna: mostraría casi todo.
    """
    if email is None:
        return None
    local, at, domain = email.rpartition("@")
    if not at:
        return "•••"
    return f"{local[: min(max(len(local) - 2, 0), 2)]}•••@{domain}"


def safe_display_name(name: str | None, email: str | None) -> str | None:
    """El nombre sin nada que revele un mail; ``None`` si no se puede asegurar.

    Es texto libre: alguien pudo poner su mail como nombre. Un mail adentro sale tapado. Va
    ``None`` si queda otra arroba, si hay un mail escrito con palabras, o si aparece la
    parte local del ``email`` de la cuenta. Que sea solo letras no cuenta: "Sofia" con
    ``sofia@...`` es su nombre.
    """
    if name is None:
        return None
    # NFKC: las otras arrobas de Unicode (U+FF20 y U+FE6B) pasan a ser ``@``.
    plain = unicodedata.normalize("NFKC", name)
    if "@" in _EMAIL_IN_TEXT.sub("", plain) or _SPELLED_AT.search(plain):
        return None
    masked = _EMAIL_IN_TEXT.sub(lambda match: mask_email(match.group()) or "", plain)
    local = _local_part(email)
    if len(local) > 2 and not local.isalpha() and local in masked.casefold():
        return None
    return masked


def _local_part(email: str | None) -> str:
    """La parte local del mail, sin ``+alias`` y sin distinguir mayúsculas."""
    local = unicodedata.normalize("NFKC", email or "").rpartition("@")[0]
    return local.partition("+")[0].casefold()


class AdminPeopleService:
    """Lista las cuentas para el operador (cross-user)."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def page(
        self, *, admin_id: UUID, range_id: str, limit: int, offset: int, team_ids: Collection[str]
    ) -> AdminPeoplePage:
        """Una página de cuentas, de la que habló más recién a la que nunca habló.

        Deja la lectura de ``admin_id`` en ``admin_audit``; NO commitea.

        ``team_ids`` son los ids de ``ADMIN_BOOTSTRAP_IDS``: con ``is_admin``, el equipo.
        Son 3 consultas sin importar cuántas cuentas haya: el total, la página y el uso de
        las cuentas de la página.
        """
        window = range_window(range_id)
        total = await self._session.scalar(select(func.count()).select_from(User))
        rows = (await self._session.execute(_people_query(window, limit, offset))).all()
        costs = await self._costs([row.id for row in rows], window)
        self._session.add(
            AdminAudit(
                admin_id=admin_id,
                action="people.list",
                target_type="user",
                meta={"range": range_id, "limit": limit, "offset": offset},
            )
        )
        return AdminPeoplePage(
            total=total or 0,
            items=[_person(row, costs.get(row.id, (0, False)), window, team_ids) for row in rows],
        )

    async def _costs(
        self, user_ids: list[UUID], window: RangeWindow
    ) -> dict[UUID, tuple[int, bool]]:
        """``(costo guardado, si está incompleto)`` de cada cuenta en el rango.

        El uso se guarda por día: ``24h`` toma entero cada día que toca, ayer y hoy.
        """
        if not user_ids:
            return {}
        rows = await LlmUsageStore(self._session).daily(
            since=usage_day(window.start), user_ids=user_ids
        )
        return _sum_costs(rows)


def _sum_costs(rows: list[DailyUsageRow]) -> dict[UUID, tuple[int, bool]]:
    tokens_per_unknown_call = unknown_call_tokens()
    costs: dict[UUID, tuple[int, bool]] = {}
    for row in rows:
        cost = usage_cost(row, tokens_per_unknown_call=tokens_per_unknown_call)
        micros, incomplete = costs.get(row.user_id, (0, False))
        costs[row.user_id] = (
            micros + cost.cost_micros,
            incomplete or cost.estimated_calls > 0 or cost.uncosted_calls > 0,
        )
    return costs


def _people_query(window: RangeWindow, limit: int, offset: int) -> Select[tuple[object, ...]]:
    """La página. Cada subconsulta da una fila por cuenta: unirlas no multiplica nada."""
    in_range = ChatSession.started_at >= window.start
    chats = (
        select(
            ChatSession.user_id,
            func.count().filter(in_range).label("chats"),
            func.count(func.distinct(local_day(ChatSession.started_at)))
            .filter(in_range)
            .label("active_days"),
            func.max(ChatSession.started_at).label("last_started_at"),
            func.max(ChatSession.ended_at).label("last_ended_at"),
        )
        .group_by(ChatSession.user_id)
        .subquery("chats")
    )
    turns = (
        select(ConversationTurn.user_id, func.max(ConversationTurn.created_at).label("last_at"))
        .group_by(ConversationTurn.user_id)
        .subquery("turns")
    )
    # GREATEST de Postgres saltea los NULL: solo es NULL si no hay ninguna de las tres.
    last_chat_at = func.greatest(chats.c.last_started_at, chats.c.last_ended_at, turns.c.last_at)
    return (
        select(
            User.id,
            User.display_name,
            User.email,
            User.created_at,
            User.password_hash.is_not(None).label("has_password"),
            User.google_sub.is_not(None).label("has_google"),
            User.onboarding_completed,
            User.is_admin,
            User.premium_until,
            last_chat_at.label("last_chat_at"),
            func.coalesce(chats.c.chats, 0).label("chats"),
            func.coalesce(chats.c.active_days, 0).label("active_days"),
        )
        .outerjoin(chats, chats.c.user_id == User.id)
        .outerjoin(turns, turns.c.user_id == User.id)
        .order_by(last_chat_at.desc().nulls_last(), User.id.asc())
        .limit(limit)
        .offset(offset)
    )


def _person(
    row: Row[tuple[object, ...]],
    cost: tuple[int, bool],
    window: RangeWindow,
    team_ids: Collection[str],
) -> AdminPersonRow:
    sign_in: list[SignInMethod] = []
    if row.has_password:
        sign_in.append("password")
    if row.has_google:
        sign_in.append("google")
    cost_micros, cost_incomplete = cost
    return AdminPersonRow(
        user_id=row.id,
        display_name=safe_display_name(row.display_name, row.email),
        email_masked=mask_email(row.email),
        joined_at=row.created_at,
        last_chat_at=row.last_chat_at,
        sign_in=sign_in,
        onboarding_completed=row.onboarding_completed,
        is_team=row.is_admin or str(row.id) in team_ids,
        plan=effective_plan(row.premium_until, window.now),
        premium_until=row.premium_until,
        chats=row.chats,
        active_days=row.active_days,
        cost_micros=cost_micros,
        cost_incomplete=cost_incomplete,
    )
