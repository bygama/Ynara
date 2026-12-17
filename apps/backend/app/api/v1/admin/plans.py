"""Otorgamiento manual de Premium desde el panel (ADR-043).

Capa FINA sobre ``app/services/billing.py::set_premium_until``. Gate: ``CurrentAdmin`` (sin
admin, el 401 estático de ``get_current_admin``). Escribe solo ``users.premium_until`` y su
rastro en ``admin_audit``: ``user.plan.set`` (``target_id`` = el id opaco del usuario,
``meta`` con la fecha) o, si no hay cuenta, ``user.plan.not_found`` sin destino. Rate-limit
por admin. Funciona con el cobro apagado: así se prueba Premium sin Mercado Pago.

Regla #4: el mail sirve para encontrar la cuenta y no sale de acá: no se loguea, no va a
``admin_audit`` ni a la respuesta.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, status

from app.api.v1._http import too_many_requests
from app.core.deps import CurrentAdmin, DbSession, TokenStoreDep
from app.core.ratelimit import ADMIN_PLAN_WINDOW_SECONDS, check_admin_plan_rate_limit
from app.schemas.billing import AdminPlanIn, AdminPlanOut
from app.services.billing import set_premium_until
from app.services.plans import effective_plan

router = APIRouter()


@router.patch("/admin/users/plan", response_model=AdminPlanOut, status_code=200)
async def admin_set_user_plan(
    body: AdminPlanIn, session: DbSession, admin_id: CurrentAdmin, store: TokenStoreDep
) -> AdminPlanOut:
    """Fija hasta cuándo tiene Premium la cuenta del mail. 200; 404 si no hay cuenta; 429
    si el admin pasa el tope.

    ``premium_until`` en ``null`` o en el pasado le saca el Premium otorgado.
    """
    if not await check_admin_plan_rate_limit(store, admin_id=str(admin_id)):
        raise too_many_requests(ADMIN_PLAN_WINDOW_SECONDS)
    user = await set_premium_until(
        session, admin_id=admin_id, email=str(body.email), premium_until=body.premium_until
    )
    await session.commit()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "user_not_found", "message": "No hay una cuenta con ese mail."},
        )
    return AdminPlanOut(
        plan=effective_plan(user.premium_until, datetime.now(UTC)),
        premium_until=user.premium_until,
    )
