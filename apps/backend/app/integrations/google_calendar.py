"""Cliente HTTP de Google Calendar de solo lectura (ADR-041).

HTTP plano con ``httpx``, sin SDK de Google. Cuatro operaciones:

- ``exchange_code``: canjea el código de un solo uso del front (flujo de código de Google
  Identity Services, ``redirect_uri=postmessage``) por el refresh token y el access token.
- ``refresh_access_token``: pide un access token nuevo con el refresh token (no se guarda).
- ``revoke``: revoca un token en Google (best-effort: nunca levanta).
- ``list_events``: eventos del calendario principal en una ventana, con ``singleEvents=true``
  (cada repetición como un evento suelto) y solo los campos que Ynara importa.

Todos los pedidos llevan timeout. Los errores se mapean a códigos estables
(``GoogleCalendarError.code``) y NUNCA arrastran el texto que devolvió Google, ni tokens,
ni el contenido de los eventos (regla #4): ``str(exc)`` es solo el código.

El ``httpx.AsyncClient`` se inyecta (lo arma el lifespan o la task de Celery), así los tests
usan ``httpx.MockTransport`` sin red.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any, NamedTuple

import httpx

logger = logging.getLogger(__name__)

__all__ = [
    "CALENDAR_SCOPE",
    "EVENTS_PAGE_SIZE",
    "MAX_EVENTS",
    "CalendarEvents",
    "GoogleCalendarClient",
    "GoogleCalendarError",
    "GoogleInvalidCodeError",
    "GoogleInvalidGrantError",
    "GoogleRejectedError",
    "GoogleUnavailableError",
    "TokenGrant",
]

TOKEN_URL = "https://oauth2.googleapis.com/token"  # noqa: S105 - URL pública, no un secreto
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"

# Único permiso que se pide (ADR-041 D1): ver los eventos, sin escritura.
CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly"

# Tope de eventos por sincronización (ADR-041 D3) y tamaño de página de Google (su máximo).
MAX_EVENTS = 2500
EVENTS_PAGE_SIZE = 2500

# Solo lo que se importa: invitados, descripción, ubicación y links de videollamada no se
# piden (minimización, regla 4a).
# ``timeZone`` (top-level) es el huso del calendario: ancla los eventos de día completo.
_EVENT_FIELDS = "nextPageToken,timeZone,items(id,status,summary,start,end)"

# Razones de un 403 de Google que son transitorias o del lado de Google (cuota, límite de
# velocidad, API todavía sin propagar): se tratan como ``GoogleUnavailableError`` y el beat
# reintenta, en vez de marcar la conexión como ``error``.
_TRANSIENT_FORBIDDEN_REASONS = frozenset(
    {"ratelimitexceeded", "userratelimitexceeded", "quotaexceeded", "accessnotconfigured"}
)

# Timeout de cada pedido a Google. El de conexión es corto: un Google caído no cuelga al
# usuario ni al worker.
REQUEST_TIMEOUT = httpx.Timeout(10.0, connect=5.0)


class GoogleCalendarError(Exception):
    """Base de los errores del cliente. ``code`` es estable; el mensaje es solo el código."""

    code = "google_error"

    def __init__(self) -> None:
        super().__init__(self.code)


class GoogleInvalidCodeError(GoogleCalendarError):
    """Google rechazó el código de autorización (inválido, vencido o ya usado)."""

    code = "invalid_code"


class GoogleInvalidGrantError(GoogleCalendarError):
    """El refresh token ya no sirve: la persona revocó el acceso o venció (``revoked``)."""

    code = "invalid_grant"


class GoogleUnavailableError(GoogleCalendarError):
    """Google no respondió o respondió con un error transitorio (timeout, 5xx, 429)."""

    code = "google_unavailable"


class GoogleRejectedError(GoogleCalendarError):
    """Google rechazó el pedido por otra causa (API sin habilitar, credenciales del cliente)."""

    code = "google_rejected"


class CalendarEvents(NamedTuple):
    """Resultado de ``list_events``.

    ``truncated``: Google tenía más eventos que el tope (no borrar lo que no se vio).
    ``time_zone``: el huso IANA del calendario (``timeZone`` de Google), o ``None``.
    """

    items: list[dict[str, Any]]
    truncated: bool
    time_zone: str | None


@dataclass(frozen=True, slots=True, repr=False)
class TokenGrant:
    """Respuesta del canje del código. ``repr`` oculto: lleva tokens."""

    access_token: str
    refresh_token: str | None
    scope: str

    def __repr__(self) -> str:
        return "TokenGrant(<redacted>)"

    @property
    def scopes(self) -> set[str]:
        return set(self.scope.split())


def _error_code(response: httpx.Response) -> str | None:
    """El ``error`` de un body OAuth de Google (``invalid_grant``…), o ``None``."""
    try:
        body = response.json()
    except ValueError:
        return None
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, str):
            return error
    return None


def _forbidden_reasons(response: httpx.Response) -> set[str]:
    """Las ``reason`` (en minúscula) de un error de la API de Google, o vacío."""
    try:
        body = response.json()
    except ValueError:
        return set()
    error = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, dict):
        return set()
    errors = error.get("errors")
    reasons: set[str] = set()
    if isinstance(errors, list):
        for entry in errors:
            reason = entry.get("reason") if isinstance(entry, dict) else None
            if isinstance(reason, str):
                reasons.add(reason.lower())
    status = error.get("status")
    if isinstance(status, str):
        reasons.add(status.lower())
    return reasons


class GoogleCalendarClient:
    """Cliente de Google OAuth + Calendar con el ``httpx.AsyncClient`` inyectado."""

    def __init__(self, http: httpx.AsyncClient, *, client_id: str, client_secret: str) -> None:
        self._http = http
        self._client_id = client_id
        self._client_secret = client_secret

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _send(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        """Un pedido con timeout; el error de transporte pasa a ``GoogleUnavailableError``."""
        try:
            return await self._http.request(method, url, timeout=REQUEST_TIMEOUT, **kwargs)
        except httpx.HTTPError as exc:
            logger.warning("google calendar transport error: %s", type(exc).__name__)
            raise GoogleUnavailableError from None

    @staticmethod
    def _raise_for_failure(response: httpx.Response) -> None:
        """5xx y 429 son transitorios, y también un 403 de cuota o límite de velocidad.

        El resto de los 4xx es un rechazo de Google (``GoogleRejectedError``).
        """
        if response.status_code >= 500 or response.status_code == 429:
            raise GoogleUnavailableError
        if (
            response.status_code == 403
            and _forbidden_reasons(response) & _TRANSIENT_FORBIDDEN_REASONS
        ):
            raise GoogleUnavailableError
        raise GoogleRejectedError

    async def exchange_code(self, code: str) -> TokenGrant:
        """Canjea el código del front por los tokens (``redirect_uri=postmessage``)."""
        response = await self._send(
            "POST",
            TOKEN_URL,
            data={
                "code": code,
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "redirect_uri": "postmessage",
                "grant_type": "authorization_code",
            },
        )
        if response.status_code == 200:
            try:
                body = response.json()
                access_token = body["access_token"]
                refresh_token = body.get("refresh_token")
                scope = body.get("scope", "")
            except (ValueError, KeyError, TypeError, AttributeError):
                raise GoogleUnavailableError from None
            if (
                not isinstance(access_token, str)
                or not isinstance(scope, str)
                or not (refresh_token is None or isinstance(refresh_token, str))
            ):
                raise GoogleUnavailableError
            return TokenGrant(
                access_token=access_token, refresh_token=refresh_token or None, scope=scope
            )
        # 400 invalid_grant / invalid_request: el código no sirve. ``invalid_client`` o
        # ``unauthorized_client`` son del cliente OAuth del backend, no de la persona.
        if response.status_code == 400 and _error_code(response) in {
            "invalid_grant",
            "invalid_request",
        }:
            raise GoogleInvalidCodeError
        self._raise_for_failure(response)
        raise GoogleRejectedError  # pragma: no cover - ``_raise_for_failure`` siempre levanta

    async def refresh_access_token(self, refresh_token: str) -> str:
        """Un access token nuevo. ``invalid_grant`` = la conexión pasó a ``revoked``."""
        response = await self._send(
            "POST",
            TOKEN_URL,
            data={
                "refresh_token": refresh_token,
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "grant_type": "refresh_token",
            },
        )
        if response.status_code == 200:
            try:
                access_token = response.json()["access_token"]
            except (ValueError, KeyError, TypeError):
                raise GoogleUnavailableError from None
            if not isinstance(access_token, str):
                raise GoogleUnavailableError
            return access_token
        if response.status_code in (400, 401) and _error_code(response) == "invalid_grant":
            raise GoogleInvalidGrantError
        self._raise_for_failure(response)
        raise GoogleRejectedError  # pragma: no cover

    async def revoke(self, token: str) -> bool:
        """Revoca un token (access o refresh) en Google. Best-effort: nunca levanta.

        ``True`` si Google lo revocó. Cualquier falla (red, 4xx, 5xx) devuelve ``False`` y se
        loguea solo el tipo: quien llama sigue igual (ADR-041 D6).
        """
        try:
            response = await self._send("POST", REVOKE_URL, data={"token": token})
        except GoogleCalendarError:
            return False
        return response.status_code == 200

    async def list_events(
        self, access_token: str, *, time_min: datetime, time_max: datetime
    ) -> CalendarEvents:
        """Los eventos del calendario principal en ``[time_min, time_max)``.

        ``singleEvents=true`` y ``orderBy=startTime``: cada repetición llega como un evento
        suelto (Ynara no traduce RRULE). Pagina hasta ``MAX_EVENTS``.

        Returns:
            ``CalendarEvents(items, truncated, time_zone)``: ``truncated`` es ``True`` si Google
            tenía más eventos que el tope, así que el llamador NO debe borrar los importados que
            no vio; ``time_zone`` es el huso del calendario (para los eventos de día completo).

        Raises:
            GoogleInvalidGrantError: Google rechazó el access token (401).
            GoogleUnavailableError / GoogleRejectedError: ver ``_raise_for_failure``.
        """
        items: list[dict[str, Any]] = []
        calendar_tz: str | None = None
        page_token: str | None = None
        headers = {"Authorization": f"Bearer {access_token}"}
        while True:
            params: dict[str, str | int] = {
                "singleEvents": "true",
                "orderBy": "startTime",
                "timeMin": time_min.isoformat(),
                "timeMax": time_max.isoformat(),
                "maxResults": min(EVENTS_PAGE_SIZE, MAX_EVENTS - len(items)),
                "fields": _EVENT_FIELDS,
            }
            if page_token:
                params["pageToken"] = page_token
            response = await self._send("GET", EVENTS_URL, params=params, headers=headers)
            if response.status_code == 401:
                raise GoogleInvalidGrantError
            if response.status_code != 200:
                self._raise_for_failure(response)
            try:
                body = response.json()
                page = body.get("items", [])
                page_token = body.get("nextPageToken")
                zone = body.get("timeZone")
            except (ValueError, AttributeError):
                raise GoogleUnavailableError from None
            if calendar_tz is None and isinstance(zone, str) and zone:
                calendar_tz = zone
            if not isinstance(page, list):
                raise GoogleUnavailableError
            items.extend(item for item in page if isinstance(item, dict))
            if len(items) >= MAX_EVENTS:
                # Hay más de lo que se importa si sobraron o si Google ofrece otra página.
                truncated = bool(page_token) or len(items) > MAX_EVENTS
                return CalendarEvents(items[:MAX_EVENTS], truncated, calendar_tz)
            if not page_token:
                return CalendarEvents(items, False, calendar_tz)
