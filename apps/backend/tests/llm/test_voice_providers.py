"""Contract tests de los clientes de voz por API con ``httpx.MockTransport`` (sin red).

Cubren, para OpenAI y ElevenLabs, el wire de cada request (URL, método, credencial,
campos del multipart o body JSON, query), la lectura de la respuesta (texto y segundos
de audio), el mapeo de errores HTTP y de red a ``LlmError``, que el error del TTS salga
de ``open_speech`` antes de empezar el stream, y que ni la credencial, ni la URL, ni el
audio, ni el texto lleguen a una excepción o a un ``repr`` (regla #4a).
"""

from __future__ import annotations

import email.policy
import json
from collections.abc import AsyncIterator, Callable
from email.message import EmailMessage
from email.parser import BytesParser
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app.core.llm_protocol import SpeechToTextProtocol, TextToSpeechProtocol
from app.llm.clients.providers._voice import (
    MALFORMED_TRANSCRIPTION,
    UNEXPECTED_SPEECH_RESPONSE,
    XiApiKeyAuth,
)
from app.llm.clients.providers.voice_elevenlabs import (
    ElevenLabsSpeechToText,
    ElevenLabsTextToSpeech,
)
from app.llm.clients.providers.voice_openai import OpenAISpeechToText, OpenAITextToSpeech
from app.llm.clients.voice import SpeechToText, TextToSpeech
from app.llm.errors import (
    LlmAuthError,
    LlmBadRequestError,
    LlmError,
    LlmProviderRejectedError,
    LlmRateLimitError,
    LlmSpendLimitError,
    LlmTimeoutError,
    LlmTransientError,
    LlmUnavailableError,
)

_OPENAI_URL = "https://voz-openai.proveedor.test/v1"
_ELEVEN_URL = "https://voz-eleven.proveedor.test/v1"
_OPENAI_KEY = "sk-test-voz-openai-0123456789"
_ELEVEN_KEY = "xi-test-voz-eleven-0123456789"
# Datos sintéticos con forma de dato de usuario: no pueden aparecer en errores ni repr.
_AUDIO = b"\x1aE\xdf\xa3-audio-sintetico-webm"
_TRANSCRIPT = "mañana tengo turno con la psicóloga a las diez"
_SPEECH_TEXT = "Listo, te agendé el turno para mañana a las diez."

Handler = Callable[[httpx.Request], httpx.Response]


def _http(handler: Handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def _openai_stt(handler: Handler, **overrides: Any) -> OpenAISpeechToText:
    kwargs: dict[str, Any] = {
        "base_url": _OPENAI_URL,
        "api_key": SecretStr(_OPENAI_KEY),
        "http_client": _http(handler),
        "model": "gpt-4o-mini-transcribe",
        "language": "es",
    }
    kwargs.update(overrides)
    return OpenAISpeechToText(**kwargs)


def _openai_tts(handler: Handler, **overrides: Any) -> OpenAITextToSpeech:
    kwargs: dict[str, Any] = {
        "base_url": _OPENAI_URL,
        "api_key": SecretStr(_OPENAI_KEY),
        "http_client": _http(handler),
        "model": "gpt-4o-mini-tts",
        "voice": "coral",
        "instructions": "Hablá en rioplatense.",
    }
    kwargs.update(overrides)
    return OpenAITextToSpeech(**kwargs)


def _eleven_stt(handler: Handler, **overrides: Any) -> ElevenLabsSpeechToText:
    kwargs: dict[str, Any] = {
        "base_url": _ELEVEN_URL,
        "api_key": SecretStr(_ELEVEN_KEY),
        "http_client": _http(handler),
        "model": "scribe_v2",
        "language": "es",
    }
    kwargs.update(overrides)
    return ElevenLabsSpeechToText(**kwargs)


def _eleven_tts(handler: Handler, **overrides: Any) -> ElevenLabsTextToSpeech:
    kwargs: dict[str, Any] = {
        "base_url": _ELEVEN_URL,
        "api_key": SecretStr(_ELEVEN_KEY),
        "http_client": _http(handler),
        "model": "eleven_multilingual_v2",
        "voice_id": "voz123",
    }
    kwargs.update(overrides)
    return ElevenLabsTextToSpeech(**kwargs)


def _multipart(request: httpx.Request) -> dict[str, EmailMessage]:
    """Las partes de un body multipart por ``name`` (parser de la stdlib)."""
    head = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
    message = BytesParser(policy=email.policy.HTTP).parsebytes(head + request.content)
    assert isinstance(message, EmailMessage)
    parts: dict[str, EmailMessage] = {}
    for part in message.iter_parts():
        assert isinstance(part, EmailMessage)
        name = part.get_param("name", header="content-disposition")
        assert isinstance(name, str)
        parts[name] = part
    return parts


def _field(parts: dict[str, EmailMessage], name: str) -> str:
    payload = parts[name].get_payload(decode=True)
    assert isinstance(payload, bytes)
    return payload.decode()


class _AudioStream(httpx.AsyncByteStream):
    """Body de streaming que entrega ``chunks`` y, si ``fail``, corta con un error de red."""

    def __init__(self, chunks: list[bytes], *, fail: bool = False) -> None:
        self._chunks = chunks
        self._fail = fail
        self.closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for chunk in self._chunks:
            yield chunk
        if self._fail:
            raise httpx.ReadError("conexión cortada")

    async def aclose(self) -> None:
        self.closed = True


# ---------- contrato ----------


def test_clients_satisfy_the_voice_protocols() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200)

    for stt in (_openai_stt(handler), _eleven_stt(handler)):
        assert isinstance(stt, SpeechToText)
        assert isinstance(stt, SpeechToTextProtocol)
    for tts in (_openai_tts(handler), _eleven_tts(handler)):
        assert isinstance(tts, TextToSpeech)
        assert isinstance(tts, TextToSpeechProtocol)


# ---------- OpenAI: STT ----------


async def test_openai_transcription_posts_multipart_with_bearer() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"text": _TRANSCRIPT})

    result = await _openai_stt(handler).transcribe(_AUDIO, content_type="audio/webm")

    [request] = requests
    assert request.method == "POST"
    assert str(request.url) == f"{_OPENAI_URL}/audio/transcriptions"
    assert request.headers["Authorization"] == f"Bearer {_OPENAI_KEY}"
    parts = _multipart(request)
    assert set(parts) == {"file", "model", "language", "response_format"}
    assert parts["file"].get_filename() == "audio.webm"
    assert parts["file"].get_content_type() == "audio/webm"
    assert parts["file"].get_payload(decode=True) == _AUDIO
    assert _field(parts, "model") == "gpt-4o-mini-transcribe"
    assert _field(parts, "language") == "es"
    assert _field(parts, "response_format") == "json"
    assert result.text == _TRANSCRIPT


@pytest.mark.parametrize(
    ("content_type", "filename"),
    [
        ("audio/mp4", "audio.mp4"),
        ("audio/m4a", "audio.m4a"),
        ("audio/x-m4a", "audio.m4a"),
        ("audio/mpeg", "audio.mp3"),
        ("audio/ogg", "audio.ogg"),
        ("audio/x-wav", "audio.wav"),
    ],
)
async def test_transcription_filename_follows_the_content_type(
    content_type: str, filename: str
) -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"text": "hola"})

    await _openai_stt(handler).transcribe(_AUDIO, content_type=content_type)

    file_part = _multipart(requests[0])["file"]
    assert file_part.get_filename() == filename
    assert file_part.get_content_type() == content_type


@pytest.mark.parametrize(
    ("usage", "seconds"),
    [
        ({"type": "duration", "seconds": 3.5}, 3.5),
        ({"type": "duration", "seconds": 4}, 4.0),
        ({"type": "tokens", "input_tokens": 12, "output_tokens": 8}, None),
        ({"type": "duration", "seconds": "3"}, None),
        ({"type": "duration", "seconds": -1}, None),
        (None, None),
    ],
    ids=["float", "int", "tokens", "texto", "negativo", "sin-usage"],
)
async def test_openai_transcription_reads_duration_usage(
    usage: dict[str, Any] | None, seconds: float | None
) -> None:
    body: dict[str, Any] = {"text": _TRANSCRIPT}
    if usage is not None:
        body["usage"] = usage

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=body)

    result = await _openai_stt(handler).transcribe(_AUDIO, content_type="audio/webm")

    assert result.audio_seconds == seconds


async def test_empty_transcript_is_valid() -> None:
    """El silencio transcribe a ``""``: no es una respuesta malformada."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"text": ""})

    result = await _openai_stt(handler).transcribe(_AUDIO, content_type="audio/webm")

    assert result.text == ""


# ---------- OpenAI: TTS ----------


async def test_openai_speech_posts_json_and_streams_mp3() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, stream=_AudioStream([b"ID3", b"-mp3"]))

    stream = await _openai_tts(handler).open_speech(_SPEECH_TEXT)

    [request] = requests
    assert request.method == "POST"
    assert str(request.url) == f"{_OPENAI_URL}/audio/speech"
    assert request.headers["Authorization"] == f"Bearer {_OPENAI_KEY}"
    assert json.loads(request.content) == {
        "model": "gpt-4o-mini-tts",
        "input": _SPEECH_TEXT,
        "voice": "coral",
        "instructions": "Hablá en rioplatense.",
        "response_format": "mp3",
    }
    assert stream.media_type == "audio/mpeg"
    assert [chunk async for chunk in stream] == [b"ID3", b"-mp3"]
    await stream.aclose()


async def test_openai_speech_omits_empty_instructions() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, content=b"ID3")

    stream = await _openai_tts(handler, instructions="   ").open_speech(_SPEECH_TEXT)
    await stream.aclose()

    assert "instructions" not in json.loads(requests[0].content)


@pytest.mark.parametrize("model", ["tts-1", "tts-1-hd", "tts-1-1106", "tts-1-hd-1106"])
async def test_openai_speech_omits_instructions_for_models_without_them(model: str) -> None:
    """La familia ``tts-1`` (con sus snapshots fechados) no acepta ``instructions``."""
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, content=b"ID3")

    stream = await _openai_tts(handler, model=model).open_speech(_SPEECH_TEXT)
    await stream.aclose()

    payload = json.loads(requests[0].content)
    assert payload["model"] == model
    assert "instructions" not in payload


# ---------- ElevenLabs: STT ----------


async def test_elevenlabs_transcription_posts_multipart_with_xi_api_key() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200, json={"text": _TRANSCRIPT, "language_code": "spa", "audio_duration_secs": 2.25}
        )

    result = await _eleven_stt(handler).transcribe(_AUDIO, content_type="audio/ogg")

    [request] = requests
    assert request.method == "POST"
    assert str(request.url) == f"{_ELEVEN_URL}/speech-to-text"
    assert request.headers["xi-api-key"] == _ELEVEN_KEY
    assert "authorization" not in request.headers
    parts = _multipart(request)
    # Sin ``enable_logging``: la retención se resuelve fuera del código (ver el cliente).
    assert set(parts) == {"file", "model_id", "language_code", "tag_audio_events"}
    assert parts["file"].get_filename() == "audio.ogg"
    assert parts["file"].get_content_type() == "audio/ogg"
    assert parts["file"].get_payload(decode=True) == _AUDIO
    assert _field(parts, "model_id") == "scribe_v2"
    assert _field(parts, "language_code") == "es"
    assert _field(parts, "tag_audio_events") == "false"
    assert result.text == _TRANSCRIPT
    assert result.audio_seconds == 2.25


async def test_elevenlabs_transcription_without_duration_has_no_seconds() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"text": _TRANSCRIPT})

    result = await _eleven_stt(handler).transcribe(_AUDIO, content_type="audio/webm")

    assert result.audio_seconds is None


# ---------- ElevenLabs: TTS ----------


async def test_elevenlabs_speech_posts_json_to_the_voice_stream() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, stream=_AudioStream([b"ID3", b"-eleven"]))

    stream = await _eleven_tts(handler).open_speech(_SPEECH_TEXT)

    [request] = requests
    assert request.method == "POST"
    assert request.url.path == "/v1/text-to-speech/voz123/stream"
    assert request.url.params["output_format"] == "mp3_44100_128"
    assert request.headers["xi-api-key"] == _ELEVEN_KEY
    assert "authorization" not in request.headers
    assert json.loads(request.content) == {
        "text": _SPEECH_TEXT,
        "model_id": "eleven_multilingual_v2",
    }
    assert stream.media_type == "audio/mpeg"
    assert [chunk async for chunk in stream] == [b"ID3", b"-eleven"]
    await stream.aclose()


async def test_elevenlabs_voice_id_cannot_change_the_path() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, content=b"ID3")

    stream = await _eleven_tts(handler, voice_id="../../admin").open_speech(_SPEECH_TEXT)
    await stream.aclose()

    assert requests[0].url.raw_path.startswith(b"/v1/text-to-speech/..%2F..%2Fadmin/stream")


# ---------- streaming: cierre y cortes ----------


@pytest.mark.parametrize("make", [_openai_tts, _eleven_tts], ids=["openai", "elevenlabs"])
async def test_speech_stream_closes_the_provider_response_once(make: Any) -> None:
    body = _AudioStream([b"ID3", b"-mp3"])

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=body)

    stream = await make(handler).open_speech(_SPEECH_TEXT)
    assert not body.closed
    await stream.aclose()
    await stream.aclose()

    assert body.closed
    assert stream.closed


@pytest.mark.parametrize("make", [_openai_tts, _eleven_tts], ids=["openai", "elevenlabs"])
async def test_a_cut_in_the_middle_of_the_audio_is_an_llm_error(make: Any) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=_AudioStream([b"ID3"], fail=True))

    stream = await make(handler).open_speech(_SPEECH_TEXT)
    received: list[bytes] = []
    with pytest.raises(LlmUnavailableError):
        async for chunk in stream:
            received.append(chunk)
    await stream.aclose()

    assert received == [b"ID3"]


# ---------- errores (los cuatro clientes) ----------


async def _call(kind: str, handler: Handler) -> object:
    """Llama al cliente ``kind`` con ``handler``; un TTS solo abre el stream."""
    if kind == "openai-stt":
        return await _openai_stt(handler).transcribe(_AUDIO, content_type="audio/webm")
    if kind == "eleven-stt":
        return await _eleven_stt(handler).transcribe(_AUDIO, content_type="audio/webm")
    if kind == "openai-tts":
        return await _openai_tts(handler).open_speech(_SPEECH_TEXT)
    return await _eleven_tts(handler).open_speech(_SPEECH_TEXT)


_KINDS = ["openai-stt", "eleven-stt", "openai-tts", "eleven-tts"]


def _assert_no_leak(exc: BaseException) -> None:
    """Regla #4a: ni la credencial, ni la URL, ni el audio, ni el texto en el error."""
    rendered = f"{exc!s} {exc!r}"
    for secret in (_OPENAI_KEY, _ELEVEN_KEY, _TRANSCRIPT, _SPEECH_TEXT, "proveedor.test"):
        assert secret not in rendered
    assert "audio-sintetico" not in rendered


@pytest.mark.parametrize("kind", _KINDS)
@pytest.mark.parametrize(
    ("status", "error_type"),
    [
        (401, LlmAuthError),
        (403, LlmAuthError),
        (400, LlmBadRequestError),
        (422, LlmBadRequestError),
        (404, LlmProviderRejectedError),
        (500, LlmUnavailableError),
        (503, LlmUnavailableError),
    ],
)
async def test_http_errors_map_to_the_llm_taxonomy(
    kind: str, status: int, error_type: type[LlmError]
) -> None:
    """El status del proveedor sale como ``LlmError``; un TTS lo levanta antes del stream."""

    def handler(request: httpx.Request) -> httpx.Response:
        # El body repite datos sensibles: el error no puede mostrarlos.
        return httpx.Response(
            status, json={"error": {"message": f"{_TRANSCRIPT} {_OPENAI_KEY} {_ELEVEN_KEY}"}}
        )

    with pytest.raises(error_type) as excinfo:
        await _call(kind, handler)

    assert str(excinfo.value).endswith(f"HTTP {status}")
    _assert_no_leak(excinfo.value)


@pytest.mark.parametrize("kind", _KINDS)
async def test_rate_limit_carries_the_retry_after(kind: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "7"}, json={"error": {}})

    with pytest.raises(LlmRateLimitError) as excinfo:
        await _call(kind, handler)

    assert excinfo.value.retry_after_s == 7.0


@pytest.mark.parametrize("kind", ["openai-tts", "eleven-tts"])
async def test_tts_reads_the_error_body_before_mapping(kind: str) -> None:
    """El body del error se lee antes de mapear: el tope de gasto no queda como 429 pelado."""

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.dumps({"error": {"code": "enforced_spend_limit_reached"}}).encode()
        return httpx.Response(429, stream=_AudioStream([body]))

    with pytest.raises(LlmSpendLimitError):
        await _call(kind, handler)


@pytest.mark.parametrize("kind", ["openai-tts", "eleven-tts"])
async def test_tts_error_closes_the_provider_response(kind: str) -> None:
    body = _AudioStream([b'{"error": {}}'])

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, stream=body)

    with pytest.raises(LlmUnavailableError):
        await _call(kind, handler)

    assert body.closed


@pytest.mark.parametrize("kind", ["openai-tts", "eleven-tts"])
@pytest.mark.parametrize("status_code", [204, 205, 301, 302, 304, 307])
async def test_tts_non_audio_success_is_a_fixed_label_error(kind: str, status_code: int) -> None:
    """Solo un 2xx con body es audio: un 204/205 o un 3xx es un rechazo, y se cierra."""
    body = _AudioStream([])

    def handler(request: httpx.Request) -> httpx.Response:
        headers = {"location": "https://otro.example/audio"} if status_code >= 300 else {}
        return httpx.Response(status_code, headers=headers, stream=body)

    with pytest.raises(LlmProviderRejectedError) as excinfo:
        await _call(kind, handler)

    assert UNEXPECTED_SPEECH_RESPONSE in str(excinfo.value)
    _assert_no_leak(excinfo.value)
    assert body.closed


@pytest.mark.parametrize("kind", _KINDS)
@pytest.mark.parametrize(
    ("exc", "error_type"),
    [
        (httpx.ReadTimeout("timeout"), LlmTimeoutError),
        (httpx.ConnectTimeout("timeout"), LlmTimeoutError),
        (httpx.ConnectError("sin red"), LlmUnavailableError),
    ],
    ids=["read-timeout", "connect-timeout", "connect-error"],
)
async def test_transport_errors_map_to_the_llm_taxonomy(
    kind: str, exc: Exception, error_type: type[LlmError]
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise exc

    with pytest.raises(error_type) as excinfo:
        await _call(kind, handler)

    _assert_no_leak(excinfo.value)


@pytest.mark.parametrize("kind", ["openai-stt", "eleven-stt"])
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, content=b"<html>no es json</html>"),
        httpx.Response(200, json={"transcript": _TRANSCRIPT}),
        httpx.Response(200, json={"text": 42}),
        httpx.Response(200, json=[_TRANSCRIPT]),
    ],
    ids=["no-json", "sin-text", "text-no-string", "lista"],
)
async def test_malformed_transcription_is_a_fixed_label_error(
    kind: str, response: httpx.Response
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return response

    with pytest.raises(LlmTransientError) as excinfo:
        await _call(kind, handler)

    assert type(excinfo.value) is LlmTransientError
    assert MALFORMED_TRANSCRIPTION in str(excinfo.value)
    _assert_no_leak(excinfo.value)


# ---------- construcción y repr ----------


@pytest.mark.parametrize(
    ("make", "override"),
    [
        (_openai_stt, {"api_key": SecretStr("  ")}),
        (_openai_stt, {"model": " "}),
        (_openai_stt, {"language": ""}),
        (_openai_tts, {"voice": ""}),
        (_eleven_stt, {"api_key": SecretStr("")}),
        (_eleven_tts, {"voice_id": "  "}),
        (_eleven_tts, {"base_url": "http://voz.proveedor.test/v1"}),
    ],
)
def test_constructor_rejects_missing_config(make: Any, override: dict[str, Any]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200)

    with pytest.raises(ValueError):
        make(handler, **override)


def test_reprs_hide_the_credentials() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200)

    clients = [_openai_stt(handler), _openai_tts(handler), _eleven_stt(handler)]
    clients.append(_eleven_tts(handler))
    for client in clients:
        rendered = repr(client) + repr(vars(client).get("_auth"))
        assert _OPENAI_KEY not in rendered
        assert _ELEVEN_KEY not in rendered
    assert repr(XiApiKeyAuth(SecretStr(_ELEVEN_KEY))) == "XiApiKeyAuth(***)"


# ---------- Velocidad de la voz (B7) ----------


async def _speech_payload(make: object, speed: float | None) -> dict[str, object]:
    """El JSON que manda el cliente de TTS al pedir ``_SPEECH_TEXT`` a ``speed``."""
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, content=b"ID3")

    stream = await make(handler).open_speech(_SPEECH_TEXT, speed=speed)  # type: ignore[operator]
    await stream.aclose()
    [request] = requests
    return json.loads(request.content)


@pytest.mark.parametrize("speed", [None, 1.0])
async def test_openai_speech_omits_speed_at_normal(speed: float | None) -> None:
    assert "speed" not in await _speech_payload(_openai_tts, speed)


@pytest.mark.parametrize(("speed", "sent"), [(1.2, 1.2), (0.8, 0.8), (9.0, 4.0), (0.1, 0.25)])
async def test_openai_speech_sends_speed_capped(speed: float, sent: float) -> None:
    assert (await _speech_payload(_openai_tts, speed))["speed"] == sent


@pytest.mark.parametrize("speed", [None, 1.0])
async def test_elevenlabs_speech_omits_voice_settings_at_normal(speed: float | None) -> None:
    assert "voice_settings" not in await _speech_payload(_eleven_tts, speed)


@pytest.mark.parametrize(("speed", "sent"), [(1.1, 1.1), (1.3, 1.2), (0.8, 0.8), (0.5, 0.7)])
async def test_elevenlabs_speech_sends_speed_capped(speed: float, sent: float) -> None:
    """ElevenLabs acepta un rango más angosto: el 1.3 del deslizador sale como 1.2."""
    payload = await _speech_payload(_eleven_tts, speed)
    assert payload["voice_settings"] == {"speed": sent}
    assert payload["text"] == _SPEECH_TEXT
