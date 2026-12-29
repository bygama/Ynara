"""``GET /v1/admin/people``: las cuentas, con su actividad y su costo en el rango.

Es la única ruta del panel que muestra el nombre y el mail (tapado) de una persona; ver
``app/services/admin_people.py`` y la enmienda de ADR-017. Gate: ``CurrentAdmin`` (sin
admin, 401 estático). No cambia nada de las cuentas, pero cada lectura queda en
``admin_audit`` (``people.list``): si no se puede anotar, la lista no sale.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.v1.admin.metrics import RangeParam
from app.core.config import get_settings
from app.core.deps import CurrentAdmin, DbSession
from app.schemas.admin_people import AdminPeoplePage
from app.services.admin_people import AdminPeopleService

router = APIRouter()

_LIMIT_DEFAULT = 50
_LIMIT_MAX = 100
# Sin tope, un offset que no entra en un bigint de Postgres sería un 500 en vez de un 422.
_OFFSET_MAX = 1_000_000


@router.get("/admin/people", response_model=AdminPeoplePage, status_code=200)
async def admin_people(
    session: DbSession,
    admin_id: CurrentAdmin,
    range: RangeParam = "7d",
    limit: Annotated[int, Query(ge=1, le=_LIMIT_MAX)] = _LIMIT_DEFAULT,
    offset: Annotated[int, Query(ge=0, le=_OFFSET_MAX)] = 0,
) -> AdminPeoplePage:
    """Una página de cuentas, de la que habló más recién a la que nunca habló."""
    page = await AdminPeopleService(session).page(
        admin_id=admin_id,
        range_id=range,
        limit=limit,
        offset=offset,
        team_ids=get_settings().admin_bootstrap_ids,
    )
    await session.commit()
    return page
