"""Helpers HTTP compartidos por los clientes de voz (ADR-029, regla #4b).

- ``XiApiKeyAuth`` manda la credencial de ElevenLabs en el header ``xi-api-key``.
- ``open_audio_stream`` manda un request de síntesis y devuelve el ``SpeechStream``
  recién con los headers de una respuesta OK; un error sale antes, como ``LlmError``.
- ``post_transcription`` manda un audio en multipart y devuelve el body JSON.
- ``transcript_text`` / ``optional_seconds`` leen el body de una transcripción.

Regla #4a: el audio, el texto, la URL y la credencial nunca llegan a una excepción ni a
un log. Los errores son etiquetas fijas (las de ``_http`` o ``MALFORMED_TRANSCRIPTION``).
"""

from __future__ import annotations

import math
from collections.abc import AsyncIterator, Generator
from typing import Any

import httpx
from pydantic import SecretStr

from app.llm.clients.providers._http import raise_for_provider_status, transport_errors
from app.llm.clients.providers._wire import json_body
from app.llm.clients.voice import SPEECH_MEDIA_TYPE, SpeechStream, audio_filename
from app.llm.errors import LlmError, LlmProviderRejectedError, LlmTransientError

# Etiqueta fija de una transcripción que no se pudo leer (body no JSON o sin ``text``).
MALFORMED_TRANSCRIPTION = "respuesta de transcripción malformada"
# Etiqueta fija del TTS que responde sin error pero sin audio (204, 205, 3xx).
UNEXPECTED_SPEECH_RESPONSE = "respuesta de síntesis inesperada"


class XiApiKeyAuth(httpx.Auth):
    """Credencial de ElevenLabs como header ``xi-api-key: <clave>``.

    Igual que ``BearerAuth``: la clave se lee del ``SecretStr`` recién al armar el
    header de cada request y no aparece en ningún ``repr``.
    """

    def __init__(self, api_key: SecretStr) -> None:
        self._api_key = api_key

    def auth_flow(self, request: httpx.Request) -> Generator[httpx.Request, httpx.Response, None]:
        request.headers["xi-api-key"] = self._api_key.get_secret_value()
        yield request

    def __repr__(self) -> str:
        return "XiApiKeyAuth(***)"


def required_secret(api_key: SecretStr, *, what: str) -> SecretStr:
    """La credencial sin espacios alrededor; ``ValueError`` si está vacía."""
    cleaned = api_key.get_secret_value().strip()
    if not cleaned:
        raise ValueError(f"el proveedor de {what} necesita una credencial")
    return SecretStr(cleaned)


def required_text(value: str, *, what: str) -> str:
    """Un id de configuración (modelo, voz) sin espacios alrededor; ``ValueError`` si vacío."""
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"el proveedor de voz necesita {what}")
    return cleaned


async def post_transcription(
    http: httpx.AsyncClient,
    *,
    url: str,
    auth: httpx.Auth,
    audio: bytes,
    content_type: str,
    fields: dict[str, str],
    timeout_s: float,
) -> Any:
    """``POST`` multipart con el audio en ``file`` y ``fields``; el body JSON de la respuesta.

    Mapea el status y los errores de red a ``LlmError``; un body que no es JSON da
    ``LlmTransientError(MALFORMED_TRANSCRIPTION)``.
    """
    files = {"file": (audio_filename(content_type), audio, content_type)}
    with transport_errors():
        response = await http.post(url, data=fields, files=files, timeout=timeout_s, auth=auth)
    raise_for_provider_status(response)
    try:
        return json_body(response)
    except LlmError as exc:
        raise LlmTransientError(MALFORMED_TRANSCRIPTION) from exc


def transcript_text(body: Any) -> str:
    """El ``text`` de una transcripción; ``LlmTransientError`` si falta o no es texto."""
    text = body.get("text") if isinstance(body, dict) else None
    if not isinstance(text, str):
        raise LlmTransientError(MALFORMED_TRANSCRIPTION)
    return text


def optional_seconds(value: Any) -> float | None:
    """Segundos de audio si ``value`` es un número finito y no negativo; si no, ``None``."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return float(value)


async def open_audio_stream(
    http: httpx.AsyncClient, request: httpx.Request, *, auth: httpx.Auth
) -> SpeechStream:
    """Manda ``request`` en streaming y devuelve el audio cuando llegan los headers OK.

    Solo un 2xx con body es audio; cualquier otro status por debajo de 400 (204, 205,
    3xx) se cierra y sale como ``LlmProviderRejectedError`` (502 en el endpoint).
    Ante un status >= 400 lee el body (así ``raise_for_provider_status`` distingue el
    tope de gasto), cierra la respuesta y levanta el ``LlmError`` mapeado: el endpoint
    responde con un error HTTP en vez de un 200 con el audio cortado. Un corte de red a
    mitad del audio sale del iterador como ``LlmError`` (``transport_errors``).
    """
    with transport_errors():
        response = await http.send(request, auth=auth, stream=True)
    if response.status_code >= httpx.codes.BAD_REQUEST:
        try:
            await response.aread()
        except httpx.HTTPError:
            # Sin body se mapea igual por el status (el 429 queda como límite de tasa).
            pass
        finally:
            await response.aclose()
        raise_for_provider_status(response)
    if not _is_audio_status(response.status_code):
        # Ni error ni audio: un 204 / 205 (sin body) o un 3xx (no se siguen redirects:
        # la credencial no viaja a otro host). Se cierra y sale como rechazo del
        # proveedor, con una etiqueta fija.
        await response.aclose()
        raise LlmProviderRejectedError(UNEXPECTED_SPEECH_RESPONSE)
    return SpeechStream(
        media_type=SPEECH_MEDIA_TYPE,
        chunks=_audio_chunks(response),
        on_close=response.aclose,
    )


def _is_audio_status(status: int) -> bool:
    """``True`` si ``status`` es un 2xx que trae body (todos menos 204 y 205)."""
    return httpx.codes.is_success(status) and status not in (
        httpx.codes.NO_CONTENT,
        httpx.codes.RESET_CONTENT,
    )


async def _audio_chunks(response: httpx.Response) -> AsyncIterator[bytes]:
    """Los bytes del audio a medida que llegan, con los errores de red como ``LlmError``."""
    with transport_errors():
        async for chunk in response.aiter_bytes():
            if chunk:
                yield chunk
