"""Último resultado real de cada proveedor de IA, para el panel admin.

El ``health`` de un proveedor (``GET /models``) da 200 aunque la cuenta no tenga crédito:
la única señal confiable es cómo terminó la última llamada de verdad. El
``ResilientClient`` avisa cada resultado a un ``ProviderCallRecorder`` (opcional: por
default no hace nada) y ``GET /v1/admin/system`` lo lee, sin llamar al modelo.

``RedisProviderCallRecorder`` lo guarda en Redis, compartido por los workers de gunicorn y
de Celery. Son dos keys por proveedor, cada una con su TTL: el último ok (la hora) y el
último error (el tipo y la hora).

- Nunca demora ni rompe el turno: ``ok`` y ``error`` solo programan la escritura, que corre
  aparte, con un tope de tiempo y sin propagar. ``aclose`` espera las que queden.
- El ok se escribe a lo sumo cada ``_OK_EVERY_S`` por proceso y proveedor, salvo que el
  resultado anterior de ese proceso haya sido un error. El error se escribe siempre.

Regla #4: solo el nombre del proveedor, un enum y la hora; de un fallo de Redis se loguea
el tipo de la excepción.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable, Coroutine, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import TYPE_CHECKING, Any, Protocol

from app.llm.errors import (
    LlmAuthError,
    LlmError,
    LlmNoCreditError,
    LlmOverloadedError,
    LlmSpendLimitError,
    LlmTimeoutError,
    LlmUnavailableError,
)

if TYPE_CHECKING:
    from redis.asyncio import Redis

logger = logging.getLogger(__name__)

_OK_PREFIX = "llm:provider_last_ok:"
_ERROR_PREFIX = "llm:provider_last_error:"
_TTL_SECONDS = 7 * 24 * 60 * 60

# Cada cuánto se reescribe un ok que sigue a otro ok, por proceso. Corto: si un proceso
# anota un error y otro sigue andando, el panel muestra el error hasta el próximo ok escrito.
_OK_EVERY_S = 5.0

# Tope de cada escritura y de la lectura del panel: con Redis colgado se abandona.
_REDIS_TIMEOUT_S = 1.0

# Reloj monotónico del último ok anotado por proveedor en ESTE proceso; un error lo saca.
# A nivel de módulo porque el worker de Celery arma un cliente nuevo en cada task.
_LAST_OK: dict[str, float] = {}


class ProviderErrorKind(StrEnum):
    """Por qué falló la última llamada a un proveedor."""

    NO_CREDIT = "no_credit"
    AUTH = "auth"
    RATE_LIMIT = "rate_limit"
    UNAVAILABLE = "unavailable"
    OTHER = "other"


def error_kind(exc: LlmError) -> ProviderErrorKind:
    """El tipo de error para el panel. El tope de gasto de la cuenta es falta de crédito."""
    if isinstance(exc, (LlmNoCreditError, LlmSpendLimitError)):
        return ProviderErrorKind.NO_CREDIT
    if isinstance(exc, LlmAuthError):
        return ProviderErrorKind.AUTH
    if isinstance(exc, LlmOverloadedError):
        return ProviderErrorKind.RATE_LIMIT
    if isinstance(exc, (LlmTimeoutError, LlmUnavailableError)):
        return ProviderErrorKind.UNAVAILABLE
    return ProviderErrorKind.OTHER


@dataclass(frozen=True)
class LastCall:
    """Lo último que se sabe de las llamadas a un proveedor."""

    last_ok_at: datetime | None = None
    last_error_at: datetime | None = None
    last_error_kind: ProviderErrorKind | None = None


class ProviderCallRecorder(Protocol):
    """Recibe cómo terminó cada llamada a un proveedor. No bloquea ni levanta."""

    def ok(self, provider: str) -> None: ...

    def error(self, provider: str, exc: LlmError) -> None: ...

    async def aclose(self) -> None: ...


class NullProviderCallRecorder:
    """El default del ``ResilientClient``: no anota nada."""

    def ok(self, provider: str) -> None:
        return None

    def error(self, provider: str, exc: LlmError) -> None:
        return None

    async def aclose(self) -> None:
        return None


class RedisProviderCallRecorder:
    """Anota el último ok y el último error de cada proveedor en Redis (fail-open)."""

    def __init__(
        self,
        redis: Redis,
        *,
        owns_redis: bool = False,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        last_ok: dict[str, float] | None = None,
        timeout_s: float = _REDIS_TIMEOUT_S,
    ) -> None:
        """``owns_redis``: ``aclose`` cierra también ``redis`` (el worker abre el suyo)."""
        self._redis = redis
        self._owns_redis = owns_redis
        self._clock = clock
        self._now = now
        self._last_ok = _LAST_OK if last_ok is None else last_ok
        self._timeout_s = timeout_s
        # Referencia fuerte a las escrituras en curso: el loop solo guarda una débil.
        self._pending: set[asyncio.Task[None]] = set()

    def ok(self, provider: str) -> None:
        written_at = self._last_ok.get(provider)
        if written_at is not None and self._clock() - written_at < _OK_EVERY_S:
            return
        # Se marca antes de escribir: con Redis caído no se reintenta en cada llamada.
        self._last_ok[provider] = self._clock()
        self._spawn(self._set(_OK_PREFIX + provider, self._now().isoformat()))

    def error(self, provider: str, exc: LlmError) -> None:
        self._last_ok.pop(provider, None)
        value = f"{error_kind(exc).value} {self._now().isoformat()}"
        self._spawn(self._set(_ERROR_PREFIX + provider, value))

    async def aclose(self) -> None:
        """Espera las escrituras en curso (cada una con su tope) y cierra lo propio."""
        if self._pending:
            await asyncio.gather(*self._pending, return_exceptions=True)
        if self._owns_redis:
            try:
                await self._redis.aclose()
            except Exception as exc:
                logger.warning("provider_calls: redis no cerró: %s", type(exc).__name__)

    def _spawn(self, write: Coroutine[Any, Any, None]) -> None:
        task = asyncio.get_running_loop().create_task(write)
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)

    async def _set(self, key: str, value: str) -> None:
        try:
            async with asyncio.timeout(self._timeout_s):
                await self._redis.set(key, value, ex=_TTL_SECONDS)
        except Exception as exc:
            logger.warning("provider_calls: no se pudo anotar: %s", type(exc).__name__)


async def read_last_calls(redis: Redis | None, providers: Sequence[str]) -> dict[str, LastCall]:
    """Lo anotado de cada proveedor; sin entrada si no hay registro o Redis no responde."""
    if redis is None or not providers:
        return {}
    keys = [prefix + name for name in providers for prefix in (_OK_PREFIX, _ERROR_PREFIX)]
    try:
        async with asyncio.timeout(_REDIS_TIMEOUT_S):
            values = await redis.mget(keys)
    except Exception as exc:
        logger.warning("provider_calls: no se pudo leer: %s", type(exc).__name__)
        return {}
    calls: dict[str, LastCall] = {}
    for index, name in enumerate(providers):
        ok_at = _parse_at(_text(values[2 * index]))
        error_at, kind = _parse_error(_text(values[2 * index + 1]))
        if ok_at is not None or error_at is not None:
            calls[name] = LastCall(ok_at, error_at, kind)
    return calls


def _text(raw: bytes | str | None) -> str:
    return raw.decode("utf-8", "replace") if isinstance(raw, bytes) else raw or ""


def _parse_at(raw: str) -> datetime | None:
    """La hora guardada, o ``None`` si falta o no se puede leer."""
    try:
        at = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return at if at.tzinfo is not None else None


def _parse_error(raw: str) -> tuple[datetime | None, ProviderErrorKind | None]:
    """``"<tipo> <hora>"``; los dos en ``None`` si alguno no se puede leer."""
    kind, _, at_raw = raw.partition(" ")
    at = _parse_at(at_raw)
    if at is None or kind not in ProviderErrorKind:
        return None, None
    return at, ProviderErrorKind(kind)
