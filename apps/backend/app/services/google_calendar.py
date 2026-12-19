"""Importación de solo lectura de Google Calendar (ADR-041): conexión y sincronización.

Como el resto de ``app/services/``, NO importa FastAPI ni arma el engine: recibe la sesión y
el cliente de Google por argumento. Solo hace ``flush``; el ``commit`` lo da el caller (el
router o el ``worker_session`` de la task de Celery).

Qué hace ``GoogleCalendarService`` (ligado a un ``user_id``, aislamiento estructural):

- ``connect(code)``: canjea el código, exige el permiso ``calendar.events.readonly`` y un
  refresh token, y guarda la conexión con el token cifrado por usuario.
- ``sync()``: pide un access token, baja los eventos de la ventana (7 días atrás, 90 adelante)
  y hace upsert por ``(user_id, external_id)``, borra los cancelados y los importados de la
  ventana que Google ya no devuelve.
- ``disconnect()`` / ``revoke_remote()``: revoca el token en Google (best-effort) y borra la
  conexión y los eventos importados (``revoke_remote`` solo revoca: lo usa el borrado de la
  cuenta, que después borra todo en cascada).

La sincronización trabaja en dos fases a propósito: primero TODA la red (token + eventos), sin
tocar la DB, y recién después las escrituras, con un lock de la fila de la conexión. Así un
corte por tiempo (el tope de 10 s del alta) casi siempre cae en la red, y dos sincronizaciones
simultáneas (el beat y un «Actualizar») se serializan en vez de chocar con el índice único.

Regla #4: ni los títulos ni los tokens llegan a un log o a una excepción; solo ids opacos,
conteos y códigos.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from cryptography.exceptions import InvalidTag
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import APP_TIMEZONE
from app.core.crypto import decrypt_google_token, encrypt_google_token
from app.core.timezones import tz_or_app, validate_iana_tz
from app.enums import EventSource, EventStatus, GoogleCalendarLinkStatus
from app.integrations.google_calendar import (
    CALENDAR_SCOPE,
    GoogleCalendarClient,
    GoogleCalendarError,
    GoogleInvalidGrantError,
    GoogleRejectedError,
    GoogleUnavailableError,
)
from app.models.calendar_event import CalendarEvent
from app.models.google_calendar_link import GoogleCalendarLink
from app.models.user import User
from app.schemas.google_calendar import GoogleCalendarStatusOut

logger = logging.getLogger(__name__)

__all__ = [
    "SYNC_FUTURE_DAYS",
    "SYNC_PAST_DAYS",
    "UNTITLED",
    "CalendarScopeMissingError",
    "GoogleCalendarNotConnectedError",
    "GoogleCalendarService",
    "NoRefreshTokenError",
    "SyncOutcome",
]

# Ventana de importación (ADR-041 D3).
SYNC_PAST_DAYS = 7
SYNC_FUTURE_DAYS = 90

UNTITLED = "Sin título"
_MINUTES_PER_DAY = 1440

# Códigos de ``last_error`` que no vienen de un error de Google.
_TOKEN_UNREADABLE = "token_unreadable"  # noqa: S105 - un código, no un secreto


class GoogleCalendarNotConnectedError(Exception):
    """No hay conexión que sincronizar (no existe, o quedó ``revoked``): el router da 409."""


class CalendarScopeMissingError(Exception):
    """La respuesta de Google no trae ``calendar.events.readonly`` (la persona lo destildó)."""


class NoRefreshTokenError(Exception):
    """El canje salió bien pero Google no devolvió refresh token (ya había autorizado antes)."""


@dataclass(frozen=True, slots=True)
class SyncOutcome:
    """Resultado de una sincronización. Solo conteos y un código: nada de contenido."""

    created: int = 0
    updated: int = 0
    deleted: int = 0
    skipped: int = 0
    error_code: str | None = None

    @property
    def ok(self) -> bool:
        return self.error_code is None


@dataclass(frozen=True, slots=True)
class _Parsed:
    """Un evento de Google ya traducido a los campos de ``calendar_events``."""

    external_id: str
    title: str
    start_at: datetime
    duration_min: int
    time_zone: str | None
    all_day: bool
    status: EventStatus


def _user_zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or APP_TIMEZONE)
    except (ZoneInfoNotFoundError, ValueError, KeyError):
        return ZoneInfo("UTC")


def _iana_or_none(value: object) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return validate_iana_tz(value)
    except ValueError:
        return None


def _parse_event(item: dict[str, Any], calendar_tz_name: str) -> _Parsed | None:
    """Traduce un evento de Google, o ``None`` si le falta el id o el inicio/fin.

    Un evento de día completo trae ``start.date`` / ``end.date`` (el fin es exclusivo): queda
    ``all_day`` a las 00:00 del huso del CALENDARIO de Google (``calendar_tz_name``), con la
    duración en días por 1440 (ADR-023). Se ancla ahí y no en ``users.time_zone``, que durante
    el onboarding todavía es ``UTC`` (se guarda recién al final). Uno con hora trae
    ``dateTime`` con offset; la duración sale de ``end - start`` (mínimo 1) y, si Google no
    manda ``timeZone`` en el evento, queda el del calendario.
    """
    external_id = item.get("id")
    start = item.get("start")
    end = item.get("end")
    if not isinstance(external_id, str) or not external_id:
        return None
    if not isinstance(start, dict) or not isinstance(end, dict):
        return None

    summary = item.get("summary")
    title = summary.strip() if isinstance(summary, str) else ""
    status = EventStatus.TENTATIVE if item.get("status") == "tentative" else EventStatus.CONFIRMED

    try:
        if "date" in start:
            start_day = date.fromisoformat(str(start["date"]))
            end_day = date.fromisoformat(str(end.get("date", start["date"])))
            days = max(1, (end_day - start_day).days)
            zone = _user_zone(calendar_tz_name)
            return _Parsed(
                external_id=external_id,
                title=title or UNTITLED,
                start_at=datetime(start_day.year, start_day.month, start_day.day, tzinfo=zone),
                duration_min=days * _MINUTES_PER_DAY,
                time_zone=calendar_tz_name,
                all_day=True,
                status=status,
            )
        start_at = datetime.fromisoformat(str(start["dateTime"]))
        end_at = datetime.fromisoformat(str(end["dateTime"]))
    except (KeyError, ValueError):
        return None
    if start_at.tzinfo is None or end_at.tzinfo is None:
        return None
    seconds = (end_at - start_at).total_seconds()
    # Redondeo hacia arriba: un evento de 90 s dura 2 min; uno de 0 s (o negativo) dura 1.
    duration_min = max(1, -int(-seconds // 60))
    return _Parsed(
        external_id=external_id,
        title=title or UNTITLED,
        start_at=start_at,
        duration_min=duration_min,
        time_zone=_iana_or_none(start.get("timeZone")) or calendar_tz_name,
        all_day=False,
        status=status,
    )


class GoogleCalendarService:
    """Conexión y sincronización con Google Calendar de UN usuario."""

    def __init__(
        self, session: AsyncSession, user_id: UUID, client: GoogleCalendarClient | None
    ) -> None:
        self._session = session
        self._user_id = user_id
        self._client = client

    # --- estado ---------------------------------------------------------------

    async def get_link(self) -> GoogleCalendarLink | None:
        return await self._session.get(GoogleCalendarLink, self._user_id)

    async def imported_count(self) -> int:
        stmt = (
            select(func.count())
            .select_from(CalendarEvent)
            .where(
                CalendarEvent.user_id == self._user_id,
                CalendarEvent.source == EventSource.GOOGLE,
            )
        )
        return (await self._session.execute(stmt)).scalar_one()

    async def status(self, *, available: bool) -> GoogleCalendarStatusOut:
        link = await self.get_link()
        if link is None:
            return GoogleCalendarStatusOut(
                available=available,
                connected=False,
                status=None,
                last_synced_at=None,
                imported_count=await self.imported_count(),
            )
        return GoogleCalendarStatusOut(
            available=available,
            connected=link.status != GoogleCalendarLinkStatus.REVOKED,
            status=link.status,
            last_synced_at=link.last_synced_at,
            imported_count=await self.imported_count(),
        )

    # --- conexión -------------------------------------------------------------

    def _require_client(self) -> GoogleCalendarClient:
        if self._client is None:
            raise GoogleUnavailableError
        return self._client

    async def connect(self, code: str, *, now: datetime | None = None) -> None:
        """Canjea el código y guarda la conexión (sin sincronizar).

        Ojo con el revoke (ADR-041, consecuencias): ``/revoke`` de Google invalida el grant
        entero de esa cuenta de Google para este cliente OAuth, no solo el token que se manda.
        Si la misma cuenta de Google está conectada en dos cuentas de Ynara, revocar en una
        corta también la otra (queda ``revoked`` y ofrece reconectar). Por eso se revoca lo
        recibido cuando no se guarda (falta el permiso, o no vino refresh token): sin eso el
        grant quedaría vivo sin dueño, y el front reintenta con ``prompt=consent``.

        Raises:
            GoogleInvalidCodeError: Google rechazó el código.
            CalendarScopeMissingError: no vino ``calendar.events.readonly``; no se guarda nada.
            NoRefreshTokenError: no vino refresh token; no se guarda nada.
            GoogleUnavailableError / GoogleRejectedError: Google no respondió o rechazó.

        En los dos casos de «no se guarda nada» se revoca lo recibido en Google, best-effort.
        """
        client = self._require_client()
        grant = await client.exchange_code(code)
        if CALENDAR_SCOPE not in grant.scopes:
            await client.revoke(grant.refresh_token or grant.access_token)
            raise CalendarScopeMissingError
        if grant.refresh_token is None:
            await client.revoke(grant.access_token)
            raise NoRefreshTokenError

        now = now or datetime.now(UTC)
        encrypted = encrypt_google_token(self._user_id, grant.refresh_token)
        link = await self.get_link()
        # Reconectar sobre una conexión vieja NO revoca el refresh token anterior: el /revoke
        # de Google mata el grant entero de esa cuenta de Google para este cliente (ver arriba),
        # y si es la misma cuenta se llevaría puesto el token que se acaba de recibir. El token
        # viejo se pisa; si era de otra cuenta, la persona lo puede revocar desde Google.
        if link is None:
            link = GoogleCalendarLink(
                user_id=self._user_id,
                refresh_token_enc=encrypted,
                status=GoogleCalendarLinkStatus.CONNECTED,
                last_error=None,
                connected_at=now,
            )
            self._session.add(link)
        else:
            link.refresh_token_enc = encrypted
            link.status = GoogleCalendarLinkStatus.CONNECTED
            link.last_error = None
            link.connected_at = now
        await self._session.flush()
        logger.info("google calendar connected: user=%s", self._user_id)

    async def _revoke_stored(self, link: GoogleCalendarLink) -> None:
        """Revoca en Google el refresh token guardado en ``link``. Best-effort."""
        if self._client is None:
            return
        try:
            token = decrypt_google_token(self._user_id, link.refresh_token_enc)
        except (InvalidTag, ValueError):
            return
        await self._client.revoke(token)

    async def revoke_remote(self) -> None:
        """Revoca el refresh token en Google, best-effort (nunca levanta por Google)."""
        link = await self.get_link()
        if link is not None:
            await self._revoke_stored(link)

    async def _lock_link(self) -> GoogleCalendarLink | None:
        """La fila de la conexión con ``FOR UPDATE`` (serializa sync, desconexión y reconexión)."""
        return await self._session.scalar(
            select(GoogleCalendarLink)
            .where(GoogleCalendarLink.user_id == self._user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )

    async def disconnect(self) -> None:
        """Revoca en Google (si se puede), borra la conexión y los eventos importados.

        La red va antes y sin lock. Después se toma el ``FOR UPDATE`` de la conexión ANTES de
        borrar los eventos: una sincronización en curso termina su escritura (o se aborta al
        no encontrar la conexión) y no puede reinsertar eventos que queden huérfanos, de solo
        lectura y sin conexión que los borre.
        """
        await self.revoke_remote()
        await self._lock_link()
        await self._session.execute(
            delete(CalendarEvent).where(
                CalendarEvent.user_id == self._user_id,
                CalendarEvent.source == EventSource.GOOGLE,
            )
        )
        await self._session.execute(
            delete(GoogleCalendarLink).where(GoogleCalendarLink.user_id == self._user_id)
        )
        await self._session.flush()
        logger.info("google calendar disconnected: user=%s", self._user_id)

    # --- sincronización -------------------------------------------------------

    async def _record_failure(
        self, code: str, status: GoogleCalendarLinkStatus | None
    ) -> SyncOutcome:
        # Se vuelve a leer la conexión (con lock): antes de la red se cerró la transacción.
        link = await self._lock_link()
        if link is None:  # se desconectó mientras tanto
            raise GoogleCalendarNotConnectedError
        link.last_error = code
        if status is not None:
            link.status = status
        await self._session.flush()
        logger.warning("google calendar sync failed: user=%s code=%s", self._user_id, code)
        return SyncOutcome(error_code=code)

    async def sync(self, *, now: datetime | None = None) -> SyncOutcome:
        """Una sincronización completa. Levanta ``GoogleCalendarNotConnectedError`` sin conexión.

        Un error de Google NO levanta: queda en ``last_error``/``status`` de la conexión y en
        el ``SyncOutcome``. ``invalid_grant`` la pasa a ``revoked`` (los eventos importados se
        quedan); un error transitorio (timeout, 5xx, 429) deja el ``status`` como estaba para
        que el beat reintente; otro rechazo de Google la pasa a ``error``.
        """
        client = self._require_client()
        now = now or datetime.now(UTC)
        link = await self.get_link()
        if link is None or link.status == GoogleCalendarLinkStatus.REVOKED:
            raise GoogleCalendarNotConnectedError

        try:
            refresh_token = decrypt_google_token(self._user_id, link.refresh_token_enc)
        except (InvalidTag, ValueError):
            return await self._record_failure(_TOKEN_UNREADABLE, GoogleCalendarLinkStatus.ERROR)

        time_min = now - timedelta(days=SYNC_PAST_DAYS)
        time_max = now + timedelta(days=SYNC_FUTURE_DAYS)

        # Se cierra la transacción de la lectura ANTES de la red: Google puede tardar hasta
        # ~20 s y una transacción ociosa retendría una conexión del pooler (Supabase) todo ese
        # tiempo. Después de este commit no se vuelve a usar ``link``: se lo relee con lock.
        await self._session.commit()

        # Fase 1: toda la red, sin tocar la DB.
        try:
            access_token = await client.refresh_access_token(refresh_token)
            listing = await client.list_events(access_token, time_min=time_min, time_max=time_max)
        except GoogleInvalidGrantError:
            return await self._record_failure(
                GoogleInvalidGrantError.code, GoogleCalendarLinkStatus.REVOKED
            )
        except GoogleUnavailableError:
            return await self._record_failure(GoogleUnavailableError.code, None)
        except GoogleRejectedError:
            return await self._record_failure(
                GoogleRejectedError.code, GoogleCalendarLinkStatus.ERROR
            )
        except GoogleCalendarError as exc:  # pragma: no cover - subclases nuevas
            return await self._record_failure(exc.code, GoogleCalendarLinkStatus.ERROR)
        raw_items, truncated = listing.items, listing.truncated

        # Fase 2: escrituras bajo el lock de la fila de la conexión.
        link = await self._lock_link()
        if link is None:  # se desconectó mientras tanto: no se escribe nada
            raise GoogleCalendarNotConnectedError

        # Huso de los eventos de día completo: el del calendario de Google. El de la persona
        # (``users.time_zone``) es ``UTC`` hasta el final del onboarding, así que solo queda
        # de último recurso si Google no mandó ninguno.
        user = await self._session.get(User, self._user_id)
        fallback_tz = tz_or_app(user.time_zone if user is not None else None)
        calendar_tz = _iana_or_none(listing.time_zone) or fallback_tz

        existing_rows = (
            (
                await self._session.execute(
                    select(CalendarEvent).where(
                        CalendarEvent.user_id == self._user_id,
                        CalendarEvent.source == EventSource.GOOGLE,
                    )
                )
            )
            .scalars()
            .all()
        )
        existing = {row.external_id: row for row in existing_rows if row.external_id}

        created = updated = deleted = skipped = 0
        seen: set[str] = set()
        for item in raw_items:
            external_id = item.get("id")
            if item.get("status") == "cancelled":
                if isinstance(external_id, str):
                    seen.add(external_id)
                    gone = existing.pop(external_id, None)
                    if gone is not None:
                        await self._session.delete(gone)
                        deleted += 1
                continue
            parsed = _parse_event(item, calendar_tz)
            if parsed is None:
                skipped += 1
                continue
            seen.add(parsed.external_id)
            row = existing.get(parsed.external_id)
            if row is None:
                row = CalendarEvent(
                    user_id=self._user_id,
                    source=EventSource.GOOGLE,
                    external_id=parsed.external_id,
                    mode=None,
                    location=None,
                    recurrence=None,
                )
                self._session.add(row)
                existing[parsed.external_id] = row
                created += 1
            else:
                updated += 1
            row.title = parsed.title
            row.start_at = parsed.start_at
            row.duration_min = parsed.duration_min
            row.time_zone = parsed.time_zone
            row.all_day = parsed.all_day
            row.status = parsed.status

        # Borra los importados de la ventana que Google ya no devuelve. Con el tope de 2500
        # alcanzado no se sabe qué quedó afuera: mejor conservar que borrar de más.
        if not truncated:
            for external_id, row in list(existing.items()):
                if external_id in seen or row.start_at is None:
                    continue
                if time_min <= row.start_at < time_max:
                    await self._session.delete(row)
                    del existing[external_id]
                    deleted += 1

        link.status = GoogleCalendarLinkStatus.CONNECTED
        link.last_synced_at = now
        link.last_error = None
        await self._session.flush()
        logger.info(
            "google calendar synced: user=%s created=%d updated=%d deleted=%d skipped=%d",
            self._user_id,
            created,
            updated,
            deleted,
            skipped,
        )
        return SyncOutcome(created=created, updated=updated, deleted=deleted, skipped=skipped)
