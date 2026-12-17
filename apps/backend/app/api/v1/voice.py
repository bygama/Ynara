"""Endpoints HTTP de la voz: ``POST /v1/voice/transcriptions`` y ``POST /v1/voice/speech``.

Capa FINA sobre los clientes de voz (ADR-029): el STT y el TTS los arma la factory por
``VOICE_STT_BACKEND`` / ``VOICE_TTS_BACKEND`` y llegan por las deps
``get_speech_to_text`` / ``get_text_to_speech`` (``None`` si el backend es ``off``).

Decisiones de diseño:

(1) El audio es efímero (ADR-029 D2). El de la transcripción llega como el **body
    crudo** del request, no en multipart: el multipart de Starlette necesita
    ``python-multipart`` y vuelca a disco los archivos grandes. Se lee de
    ``request.stream()`` a memoria, con tope (``VOICE_MAX_AUDIO_BYTES``), se le manda
    al proveedor y se descarta. El sintetizado se reenvía al cliente a medida que llega,
    sin juntarlo entero.

(2) La transcripción **solo transcribe**: no llama al chat. El cliente manda después el
    texto a ``/v1/chat`` como cualquier mensaje escrito, así un turno hablado pasa por
    los mismos controles (crisis, topes, memoria, persistencia).

(3) El error del proveedor de TTS sale ANTES del stream: ``open_speech`` espera los
    headers del proveedor, así un 401, un 429 o una caída se responden con su status y
    no como un 200 con el audio cortado. Un corte a mitad del audio ya no puede cambiar
    el status: el stream termina y el log dice por qué.

(4) Regla #4a: una línea de log por request que pasa los chequeos baratos, con el
    usuario (UUID opaco), el sentido, el backend, el tamaño (bytes del audio o
    caracteres del texto), los segundos de audio, la latencia y el resultado (``ok``,
    la clase del error, ``quota_exceeded``, ``deadline``, ``upload_timeout``,
    ``client_disconnected`` o ``aborted``). Nunca el audio, la transcripción ni el
    texto; de un error, solo el nombre de su clase.

(5) Consumo acotado (``app/core/voice_quota.py``): además del rate-limit por minuto, una
    cuota DIARIA por usuario, en segundos de audio (STT) y en caracteres (TTS), con el
    día cortado a la medianoche de Buenos Aires. Se RESERVA con un INCRBY atómico antes
    de llamar al proveedor (el STT, los segundos estimados por tamaño; el TTS, los
    caracteres del texto): si no entra, se devuelve y sale 429. La reserva se queda
    aunque la llamada falle o venza el plazo (el proveedor puede cobrarla); solo se
    devuelve si el proveedor no llegó a llamarse. Si el STT informa la duración real,
    se ajusta a esa.

(6) Plazo total por request (``VOICE_REQUEST_DEADLINE_S``), contado desde que pasan los
    chequeos con Redis (rate-limit y cuota), así una demora de Redis no se le atribuye
    al cliente: cubre la subida del audio (una subida lenta corta con 408
    ``voice_upload_timeout``: la demora es del cliente), la llamada al STT y, en el TTS,
    la espera hasta los headers del proveedor (504 ``voice_timeout``: la demora es del
    proveedor). Una vez que el audio sintetizado empezó a salir, el plazo ya no aplica.

(7) Si el cliente corta mientras sube el audio, la lectura termina sin 500: se loguea
    ``client_disconnected`` y se responde 499, sin llamar al proveedor ni reservar
    cuota. Nadie recibe ese 499 y uvicorn tampoco lo escribe en su log de acceso (el
    cliente ya no está): el registro es nuestra línea ``outcome=client_disconnected``.

Errores (``detail`` con ``code`` y ``message``; el 429 del rate-limit es el del resto de
la API): 401 sin token, 415 tipo de audio fuera de la allowlist, 413 audio más grande
que el tope, 408 ``voice_upload_timeout`` (el audio no terminó de llegar a tiempo), 422
audio vacío o texto vacío o largo, 429 rate-limit (con ``Retry-After``), 429
``voice_quota_exceeded`` (cuota del día agotada, con ``Retry-After`` hasta la medianoche
local), 503 ``voice_disabled`` (backend ``off``) o ``voice_unavailable`` (proveedor
caído o con límite de tasa, con ``Retry-After`` si lo mandó), 504 ``voice_timeout``, 422
``voice_rejected`` (el proveedor no pudo procesar el pedido) y 502
``voice_provider_error`` (credencial, respuesta malformada o inesperada u otro rechazo).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import math
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from starlette.requests import ClientDisconnect
from starlette.types import Receive, Scope, Send

from app.api.v1._http import too_many_requests
from app.core.config import get_settings
from app.core.deps import (
    CurrentUser,
    DbSession,
    TokenStoreDep,
    get_speech_to_text,
    get_text_to_speech,
)
from app.core.llm_protocol import SpeechToTextProtocol, TextToSpeechProtocol
from app.core.ratelimit import check_voice_stt_rate_limit, check_voice_tts_rate_limit
from app.core.voice_quota import (
    release,
    reserve_speech_chars,
    reserve_stt_seconds,
    seconds_until_local_midnight,
    settle_stt_seconds,
    stt_seconds_used,
)
from app.llm.clients.voice import AUDIO_EXTENSIONS, SpeechStream
from app.llm.errors import (
    LlmBadRequestError,
    LlmError,
    LlmRateLimitError,
    LlmTimeoutError,
    LlmUnavailableError,
)
from app.models.user import User
from app.schemas.voice import SpeechRequest, TranscriptionOut
from app.services.plans import PlanLimits, effective_plan, plan_limits
from app.services.preferences import voice_speed

router = APIRouter()
logger = logging.getLogger(__name__)

SpeechToTextDep = Annotated[SpeechToTextProtocol | None, Depends(get_speech_to_text)]
TextToSpeechDep = Annotated[TextToSpeechProtocol | None, Depends(get_text_to_speech)]

# Códigos y mensajes de error. Neutros: ni el audio, ni el texto, ni lo que dijo el
# proveedor (regla #4a). El ``message`` es para mostrarle a la persona.
_DISABLED = ("voice_disabled", "La voz no está disponible.")
_UNSUPPORTED = ("unsupported_media_type", "Ese formato de audio no está soportado.")
_TOO_LARGE = ("audio_too_large", "El audio es demasiado largo.")
_EMPTY = ("audio_empty", "El audio llegó vacío.")
_TOO_LONG = ("speech_too_long", "El texto es demasiado largo para leerlo en voz alta.")
_UNAVAILABLE = ("voice_unavailable", "La voz no está disponible ahora, probá en un rato.")
_TIMEOUT = ("voice_timeout", "La voz tardó demasiado en responder, probá de nuevo.")
_REJECTED = ("voice_rejected", "No se pudo procesar el pedido de voz.")
_PROVIDER = ("voice_provider_error", "No se pudo procesar el pedido de voz.")
_QUOTA = (
    "voice_quota_exceeded",
    "Llegaste al límite de voz de hoy. Mañana vas a poder usarla de nuevo; mientras, "
    "podés seguir escribiendo.",
)
_UPLOAD_TIMEOUT = ("voice_upload_timeout", "El audio tardó demasiado en llegar, probá de nuevo.")

# Resultados del log que no son ni ``ok`` ni la clase de un error del proveedor.
_ABORTED = "aborted"  # el cliente cortó el TTS antes de recibir todo el audio
_QUOTA_EXCEEDED = "quota_exceeded"
_DEADLINE = "deadline"  # venció el plazo total esperando al proveedor
_UPLOAD_TIMEOUT_OUTCOME = "upload_timeout"  # venció el plazo total subiendo el audio
_CLIENT_DISCONNECTED = "client_disconnected"

# Status del request que el cliente cortó mientras subía el audio (la convención de nginx
# para "el cliente cerró la conexión"). Nadie lo recibe y uvicorn no lo escribe en su
# log de acceso: el registro es la línea ``outcome=client_disconnected``.
_CLIENT_CLOSED_REQUEST = 499


class _UploadAborted(Exception):
    """El cliente cortó la conexión mientras subía el audio (lleva solo cuántos bytes)."""

    def __init__(self, received: int) -> None:
        super().__init__("upload aborted")
        self.received = received


def _voice_error(
    status_code: int, error: tuple[str, str], *, retry_after: int | None = None
) -> HTTPException:
    """``HTTPException`` con ``detail = {code, message}`` y, si hay, ``Retry-After``."""
    code, message = error
    headers = {"Retry-After": str(retry_after)} if retry_after is not None else None
    return HTTPException(
        status_code=status_code, detail={"code": code, "message": message}, headers=headers
    )


def _provider_error(exc: LlmError) -> HTTPException:
    """Mapea un ``LlmError`` del proveedor de voz a la respuesta HTTP.

    - límite de tasa (429)          -> 503 ``voice_unavailable`` (+ ``Retry-After``)
    - timeout                       -> 504 ``voice_timeout``
    - caída / no se pudo conectar   -> 503 ``voice_unavailable``
    - request inválido (400 / 422)  -> 422 ``voice_rejected`` (p.ej. audio ilegible)
    - el resto (credencial, 4xx propio, respuesta malformada) -> 502
      ``voice_provider_error``: es de la config o del proveedor, no del cliente.
    """
    if isinstance(exc, LlmRateLimitError):
        wait = math.ceil(exc.retry_after_s) if exc.retry_after_s is not None else None
        return _voice_error(status.HTTP_503_SERVICE_UNAVAILABLE, _UNAVAILABLE, retry_after=wait)
    if isinstance(exc, LlmTimeoutError):
        return _voice_error(status.HTTP_504_GATEWAY_TIMEOUT, _TIMEOUT)
    if isinstance(exc, LlmUnavailableError):
        return _voice_error(status.HTTP_503_SERVICE_UNAVAILABLE, _UNAVAILABLE)
    if isinstance(exc, LlmBadRequestError):
        return _voice_error(status.HTTP_422_UNPROCESSABLE_CONTENT, _REJECTED)
    return _voice_error(status.HTTP_502_BAD_GATEWAY, _PROVIDER)


def _audio_content_type(raw: str | None) -> str | None:
    """El tipo del audio sin parámetros (``audio/webm;codecs=opus`` -> ``audio/webm``).

    ``None`` si no viene o no está en la allowlist (``AUDIO_EXTENSIONS``).
    """
    if not raw:
        return None
    media_type = raw.split(";", 1)[0].strip().lower()
    return media_type if media_type in AUDIO_EXTENSIONS else None


def _declared_length(raw: str | None) -> int | None:
    """El ``Content-Length`` como entero, o ``None`` si falta o no se puede leer.

    Si no se puede leer, el tope lo aplica igual la lectura del stream.
    """
    if raw is None or not raw.strip().isdigit():
        return None
    return int(raw.strip())


async def _read_audio(request: Request, *, limit: int) -> bytes:
    """El body entero en memoria, cortando con 413 apenas supera ``limit`` bytes.

    No usa ``request.body()``: ese lee todo antes de poder medirlo. Nada toca el disco.
    Si el cliente corta a mitad de la subida, levanta ``_UploadAborted`` (no un 500).
    """
    buffer = bytearray()
    try:
        async for chunk in request.stream():
            buffer.extend(chunk)
            if len(buffer) > limit:
                raise _voice_error(status.HTTP_413_CONTENT_TOO_LARGE, _TOO_LARGE)
    except ClientDisconnect:
        raise _UploadAborted(len(buffer)) from None
    return bytes(buffer)


def _deadline_at(seconds: float) -> float:
    """El instante (reloj del event loop) en que vence el plazo total del request."""
    return asyncio.get_running_loop().time() + seconds


def _expired(deadline_at: float) -> bool:
    """``True`` si el plazo total ya venció."""
    return asyncio.get_running_loop().time() >= deadline_at


def _quota_exceeded() -> HTTPException:
    """429 ``voice_quota_exceeded`` con ``Retry-After`` hasta la medianoche local."""
    return _voice_error(
        status.HTTP_429_TOO_MANY_REQUESTS, _QUOTA, retry_after=seconds_until_local_midnight()
    )


def _log_call(
    *,
    user_id: UUID,
    direction: str,
    backend: str,
    size: str,
    audio_seconds: float | None,
    started: float,
    outcome: str,
) -> None:
    """Una línea por llamada al proveedor (regla #4a: sin audio ni texto)."""
    latency_ms = round((time.perf_counter() - started) * 1000)
    level = logging.INFO if outcome == "ok" else logging.WARNING
    logger.log(
        level,
        "voice call: user=%s direction=%s backend=%s %s audio_seconds=%s latency_ms=%d outcome=%s",
        user_id,
        direction,
        backend,
        size,
        "-" if audio_seconds is None else f"{audio_seconds:.2f}",
        latency_ms,
        outcome,
    )


class _SpeechResponse(StreamingResponse):
    """``StreamingResponse`` que corre ``on_finish`` pase lo que pase.

    El ``finally`` del generador no alcanza: si el cliente ya cortó cuando la respuesta
    empieza (p.ej. mientras se esperaban los headers del proveedor), Starlette nunca
    arranca el generador y su ``finally`` no corre. ``on_finish`` cierra el stream del
    proveedor y escribe la línea de log en todos los caminos.
    """

    def __init__(
        self,
        content: AsyncIterator[bytes],
        *,
        on_finish: Callable[[], Awaitable[None]],
        **kwargs: Any,
    ) -> None:
        super().__init__(content, **kwargs)
        self._on_finish = on_finish

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await self._on_finish()


VoiceLimitsLoader = Callable[[], Awaitable[PlanLimits]]

# Cuánto se espera a la base por el plan antes de seguir con los topes gratuitos: un SELECT
# por PK; más que esto es una base con problemas.
_PLAN_READ_TIMEOUT_S = 1.0


def get_voice_limits_loader(session: DbSession, user_id: CurrentUser) -> VoiceLimitsLoader:
    """Dependencia que devuelve cómo leer los topes de voz del plan del usuario (ADR-043).

    Devuelve una función, como ``get_voice_speed_loader``, para que la lectura corra recién
    después de los chequeos baratos. Lee ``users.premium_until`` y cierra la sesión: el
    pedido no retiene una conexión del pool mientras habla el proveedor. Si la lectura
    falla o tarda más de ``_PLAN_READ_TIMEOUT_S``, los topes gratuitos (los de siempre): la
    voz no se cae por el plan. Se loguea solo el tipo del error (regla #4a).
    """

    async def load() -> PlanLimits:
        premium_until = None
        try:
            async with asyncio.timeout(_PLAN_READ_TIMEOUT_S):
                premium_until = await session.scalar(
                    select(User.premium_until).where(User.id == user_id)
                )
        except Exception as exc:
            logger.warning("voice plan: no se pudo leer el plan: %s", type(exc).__name__)
        finally:
            with contextlib.suppress(Exception):
                await session.close()
        return plan_limits(effective_plan(premium_until, datetime.now(UTC)), get_settings())

    return load


VoiceLimitsDep = Annotated[VoiceLimitsLoader, Depends(get_voice_limits_loader)]


@router.post("/voice/transcriptions", response_model=TranscriptionOut, status_code=200)
async def transcribe(
    request: Request,
    user_id: CurrentUser,
    store: TokenStoreDep,
    speech_to_text: SpeechToTextDep,
    load_limits: VoiceLimitsDep,
) -> TranscriptionOut | Response:
    """Transcribe el audio del body (crudo, con su ``Content-Type``) y devuelve el texto.

    Orden: voz apagada (503) -> tipo de audio (415) -> ``Content-Length`` sobre el tope
    (413) -> rate-limit por ``user_id`` (429) -> cuota del día ya agotada (429
    ``voice_quota_exceeded``, sin leer el audio) -> arranca el plazo total -> lectura
    del body con tope (413) y dentro del plazo (408) -> audio vacío (422) -> reserva de
    los segundos estimados por tamaño (429 si no entran) -> proveedor, dentro del plazo
    (504). Así un pedido inválido no gasta cuota ni lee el audio. La reserva se queda
    aunque el proveedor falle; si informa la duración real, se ajusta a esa. Si el
    cliente corta durante la subida: 499, sin proveedor ni reserva. El texto puede
    volver vacío (silencio): el cliente decide qué hacer.
    """
    settings = get_settings()
    if speech_to_text is None:
        raise _voice_error(status.HTTP_503_SERVICE_UNAVAILABLE, _DISABLED)
    content_type = _audio_content_type(request.headers.get("content-type"))
    if content_type is None:
        raise _voice_error(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, _UNSUPPORTED)
    declared = _declared_length(request.headers.get("content-length"))
    if declared is not None and declared > settings.voice_max_audio_bytes:
        raise _voice_error(status.HTTP_413_CONTENT_TOO_LARGE, _TOO_LARGE)
    if not await check_voice_stt_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.voice_stt_window_seconds)

    backend = settings.voice_stt_backend
    started = time.perf_counter()

    def log(size: str, outcome: str, audio_seconds: float | None = None) -> None:
        _log_call(
            user_id=user_id,
            direction="stt",
            backend=backend,
            size=size,
            audio_seconds=audio_seconds,
            started=started,
            outcome=outcome,
        )

    # El tope del día es el del plan (ADR-043): sin Premium, ``VOICE_DAILY_AUDIO_SECONDS``.
    limit = (await load_limits()).voice_audio_seconds
    # Chequeo barato antes de leer el audio: si el día ya está agotado, ni se sube.
    if await stt_seconds_used(store, user_id=str(user_id)) >= limit:
        log("bytes=-", _QUOTA_EXCEEDED)
        raise _quota_exceeded()
    # El plazo arranca después de los chequeos con Redis: una demora de Redis no sale
    # como un 408 "el audio tardó en llegar".
    deadline_at = _deadline_at(settings.voice_request_deadline_s)
    try:
        async with asyncio.timeout_at(deadline_at):
            audio = await _read_audio(request, limit=settings.voice_max_audio_bytes)
    except TimeoutError:
        log("bytes=-", _UPLOAD_TIMEOUT_OUTCOME)
        raise _voice_error(status.HTTP_408_REQUEST_TIMEOUT, _UPLOAD_TIMEOUT) from None
    except _UploadAborted as aborted:
        log(f"bytes={aborted.received}", _CLIENT_DISCONNECTED)
        return Response(status_code=_CLIENT_CLOSED_REQUEST)
    if not audio:
        raise _voice_error(status.HTTP_422_UNPROCESSABLE_CONTENT, _EMPTY)

    size = f"bytes={len(audio)}"
    reservation = await reserve_stt_seconds(
        store, user_id=str(user_id), size_bytes=len(audio), limit=limit
    )
    if reservation is None:
        log(size, _QUOTA_EXCEEDED)
        raise _quota_exceeded()
    if _expired(deadline_at):
        # El proveedor no llegó a llamarse: la reserva se devuelve entera.
        await release(store, reservation)
        log(size, _DEADLINE)
        raise _voice_error(status.HTTP_504_GATEWAY_TIMEOUT, _TIMEOUT)
    started = time.perf_counter()
    # Desde acá el proveedor ya recibió el pedido: si falla o vence el plazo, la reserva
    # se queda (el proveedor puede cobrarlo igual).
    try:
        async with asyncio.timeout_at(deadline_at):
            result = await speech_to_text.transcribe(audio, content_type=content_type)
    except TimeoutError:
        log(size, _DEADLINE)
        raise _voice_error(status.HTTP_504_GATEWAY_TIMEOUT, _TIMEOUT) from None
    except LlmError as exc:
        log(size, type(exc).__name__)
        raise _provider_error(exc) from exc
    if result.audio_seconds is not None:
        # Duración real informada: la reserva por tamaño se ajusta a esa.
        await settle_stt_seconds(store, reservation, audio_seconds=result.audio_seconds)
    log(size, "ok", result.audio_seconds)
    return TranscriptionOut(text=result.text)


VoiceSpeedLoader = Callable[[], Awaitable[float | None]]

# Cuánto se espera a la base por la velocidad guardada antes de seguir con la normal: es
# un SELECT por PK, así que más que esto es una base con problemas, no una lectura lenta.
_SPEED_READ_TIMEOUT_S = 1.0


def get_voice_speed_loader(session: DbSession, user_id: CurrentUser) -> VoiceSpeedLoader:
    """Dependencia que devuelve cómo leer la velocidad de la voz del usuario.

    Devuelve una función y no el valor para que la lectura de la base corra recién
    después de los chequeos baratos (voz apagada, largo, rate-limit), como en el resto
    de la API: un pedido rechazado no toca el pool. La velocidad sale de
    ``preferences.voice_speed`` acotada (``app/services/preferences.py``); sin fila, sin
    valor, si la lectura falla o si tarda más de ``_SPEED_READ_TIMEOUT_S``, ``None`` (la
    velocidad del proveedor): la voz no se cae ni se demora por un ajuste. Se loguea
    solo el tipo del error (regla #4a).

    Después de leer, la sesión se cierra: con un ``StreamingResponse`` el cierre de
    ``get_db`` corre recién cuando termina el audio, y sin esto la conexión quedaría
    tomada del pool todo lo que dura la síntesis. Es solo lectura, no hay nada que
    commitear.
    """

    async def load() -> float | None:
        try:
            async with asyncio.timeout(_SPEED_READ_TIMEOUT_S):
                user = await session.get(User, user_id)
            preferences = None if user is None else user.preferences
        except Exception as exc:
            # Cualquier falla (base caída, pool agotado, timeout) cae a la velocidad normal.
            logger.warning("voice speed: no se pudo leer el ajuste: %s", type(exc).__name__)
            return None
        finally:
            with contextlib.suppress(Exception):
                await session.close()
        return voice_speed(preferences)

    return load


VoiceSpeedDep = Annotated[VoiceSpeedLoader, Depends(get_voice_speed_loader)]


@router.post("/voice/speech", status_code=200)
async def speak(
    body: SpeechRequest,
    user_id: CurrentUser,
    store: TokenStoreDep,
    text_to_speech: TextToSpeechDep,
    load_speed: VoiceSpeedDep,
    load_limits: VoiceLimitsDep,
) -> StreamingResponse:
    """Sintetiza ``body.text`` y devuelve el audio en streaming (``audio/mpeg``).

    Orden: voz apagada (503) -> texto más largo que ``VOICE_MAX_SPEECH_CHARS`` (422;
    el vacío o el de más de 4096 ya lo rechaza el schema) -> rate-limit por ``user_id``
    (429) -> velocidad de la voz de la persona (``preferences.voice_speed``, acotada; sin
    ajuste, la del proveedor) -> reserva de los caracteres del texto en la cuota del día (429
    ``voice_quota_exceeded`` si no entran) -> arranca el plazo total -> ``open_speech``
    dentro del plazo (los errores del proveedor salen acá, antes del 200; el plazo
    vencido, 504; en los dos casos la reserva se queda) -> stream. El stream del
    proveedor se cierra siempre al terminar, también si el cliente corta antes, incluso
    antes de que empiece el audio (``_SpeechResponse``).
    """
    settings = get_settings()
    if text_to_speech is None:
        raise _voice_error(status.HTTP_503_SERVICE_UNAVAILABLE, _DISABLED)
    text = body.text
    if len(text) > settings.voice_max_speech_chars:
        raise _voice_error(status.HTTP_422_UNPROCESSABLE_CONTENT, _TOO_LONG)
    if not await check_voice_tts_rate_limit(store, user_id=str(user_id)):
        raise too_many_requests(settings.voice_tts_window_seconds)

    backend = settings.voice_tts_backend
    chars = len(text)
    started = time.perf_counter()

    def log(outcome: str) -> None:
        _log_call(
            user_id=user_id,
            direction="tts",
            backend=backend,
            size=f"chars={chars}",
            audio_seconds=None,
            started=started,
            outcome=outcome,
        )

    speed = await load_speed()
    # El tope del día es el del plan (ADR-043): sin Premium, ``VOICE_DAILY_SPEECH_CHARS``.
    limits = await load_limits()
    reservation = await reserve_speech_chars(
        store, user_id=str(user_id), chars=chars, limit=limits.voice_speech_chars
    )
    if reservation is None:
        log(_QUOTA_EXCEEDED)
        raise _quota_exceeded()
    # El plazo arranca después de los chequeos con Redis y justo antes del proveedor.
    # Desde acá la reserva se queda aunque falle o venza el plazo (puede cobrarse).
    deadline_at = _deadline_at(settings.voice_request_deadline_s)
    try:
        async with asyncio.timeout_at(deadline_at):
            stream = await text_to_speech.open_speech(text, speed=speed)
    except TimeoutError:
        log(_DEADLINE)
        raise _voice_error(status.HTTP_504_GATEWAY_TIMEOUT, _TIMEOUT) from None
    except LlmError as exc:
        log(type(exc).__name__)
        raise _provider_error(exc) from exc
    try:
        return _speech_response(
            stream, user_id=user_id, backend=backend, chars=chars, started=started
        )
    except BaseException:
        # Entre que el stream del proveedor se abrió y la respuesta se hace cargo de él
        # no hay ningún ``await``; igual, si algo falla o cancela ahí, se cierra acá.
        await stream.aclose()
        raise


def _speech_response(
    stream: SpeechStream, *, user_id: UUID, backend: str, chars: int, started: float
) -> StreamingResponse:
    """La respuesta en streaming que se hace cargo de ``stream`` (lo cierra siempre)."""
    # Progreso del stream: lo escribe el generador y lo lee ``_finish`` para el log.
    progress: dict[str, Any] = {"sent": 0, "outcome": _ABORTED, "logged": False}

    async def _audio() -> AsyncIterator[bytes]:
        try:
            async for chunk in stream:
                progress["sent"] += len(chunk)
                yield chunk
            progress["outcome"] = "ok"
        except LlmError as exc:
            # El 200 ya salió: el stream termina acá y el log dice por qué.
            progress["outcome"] = type(exc).__name__
        finally:
            await stream.aclose()

    async def _finish() -> None:
        """Cierra el stream del proveedor (idempotente) y loguea una sola vez."""
        try:
            await stream.aclose()
        finally:
            if not progress["logged"]:
                progress["logged"] = True
                _log_call(
                    user_id=user_id,
                    direction="tts",
                    backend=backend,
                    size=f"chars={chars} bytes={progress['sent']}",
                    audio_seconds=None,
                    started=started,
                    outcome=progress["outcome"],
                )

    return _SpeechResponse(
        _audio(),
        on_finish=_finish,
        media_type=stream.media_type,
        # Audio efímero: ni el navegador ni un intermediario lo guardan.
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
