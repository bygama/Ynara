"""Tests de ``POST /v1/voice/transcriptions`` y ``POST /v1/voice/speech`` (ADR-029).

Corren el stack HTTP real (``ASGITransport``) sin DB ni red: el usuario sale del JWT,
el rate-limit usa el ``InMemoryTokenStore`` del conftest y el STT/TTS son dobles en
memoria (overrides de ``get_speech_to_text`` / ``get_text_to_speech``). Cubren auth,
el tipo y el tamaño del audio (415, 413 por header y por stream, 422), el texto (422),
el rate-limit (429), la voz apagada (503), el mapeo de errores del proveedor, el audio
en streaming con su cierre (también si el cliente corta) y que los logs no lleven ni
la transcripción, ni el texto, ni el audio (regla #4a).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from httpx import ASGITransport
from sqlalchemy.exc import OperationalError

from app.api.v1 import voice
from app.core.config import Settings, get_settings
from app.core.deps import get_speech_to_text, get_text_to_speech
from app.core.security import create_access_token
from app.core.token_store import InMemoryTokenStore
from app.core.voice_quota import speech_chars_used, stt_seconds_used
from app.llm.clients.voice import (
    FAKE_SPEECH_CHUNKS,
    FakeSpeechToText,
    FakeTextToSpeech,
    SpeechStream,
    Transcription,
)
from app.llm.errors import (
    LlmAuthError,
    LlmBadRequestError,
    LlmError,
    LlmProviderRejectedError,
    LlmRateLimitError,
    LlmTimeoutError,
    LlmTransientError,
    LlmUnavailableError,
)
from app.main import app
from app.schemas.voice import SpeechRequest
from app.services.plans import Plan, PlanLimits, plan_limits

# Datos sintéticos con forma de dato de usuario: nunca pueden aparecer en los logs.
_TRANSCRIPT = "mañana tengo turno con la psicóloga a las diez"
_SPEECH_TEXT = "Listo, te agendé el turno con la psicóloga."
_AUDIO = b"\x1aE\xdf\xa3-audio-sintetico-de-prueba" * 4
_MAX_AUDIO = 1024
_MAX_CHARS = 100


class _RecordingSpeechToText:
    """STT en memoria: guarda el tipo y el tamaño de lo que recibe (no el audio)."""

    def __init__(self, *, error: LlmError | None = None, seconds: float | None = 2.5) -> None:
        self._error = error
        self._seconds = seconds
        self.calls: list[tuple[str, int]] = []

    async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
        self.calls.append((content_type, len(audio)))
        if self._error is not None:
            raise self._error
        return Transcription(text=_TRANSCRIPT, audio_seconds=self._seconds)


class _FailingTextToSpeech:
    """TTS cuyo ``open_speech`` falla (el proveedor respondió con error)."""

    def __init__(self, error: LlmError) -> None:
        self._error = error
        self.calls = 0

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        self.calls += 1
        raise self._error


class _CutTextToSpeech:
    """TTS que manda un pedazo de audio y se corta a mitad del stream."""

    def __init__(self) -> None:
        self.streams: list[SpeechStream] = []

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        async def chunks() -> AsyncIterator[bytes]:
            yield b"ID3"
            raise LlmUnavailableError("transport error")

        stream = SpeechStream(media_type="audio/mpeg", chunks=chunks())
        self.streams.append(stream)
        return stream


def _settings(**overrides: object) -> Settings:
    kwargs: dict[str, object] = {
        "_env_file": None,
        "DATABASE_URL": "postgresql://test:test@localhost/test",
        "REDIS_URL": "redis://localhost:6379/0",
        "JWT_SECRET": get_settings().jwt_secret,
        "VOICE_MAX_AUDIO_BYTES": _MAX_AUDIO,
        "VOICE_MAX_SPEECH_CHARS": _MAX_CHARS,
    }
    kwargs.update(overrides)
    return Settings(**kwargs)  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _voice_settings(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Topes chicos para los tests, en el router y en el rate-limit."""
    settings = _settings()
    monkeypatch.setattr("app.api.v1.voice.get_settings", lambda: settings)
    monkeypatch.setattr("app.core.ratelimit.get_settings", lambda: settings)
    app.state.token_store = InMemoryTokenStore()
    # Sin DB: la velocidad de la voz del usuario sale de este loader (sin ajuste guardado).
    _use_speed(None)
    # Sin DB: el plan del usuario es el gratuito (los topes de siempre).
    _use_plan(Plan.FREE)
    yield
    app.dependency_overrides.clear()


async def _no_speed() -> float | None:
    """Loader de la velocidad para llamar a ``voice.speak`` directo: sin ajuste guardado."""
    return None


def _use_speed(speed: float | None) -> list[int]:
    """La velocidad guardada que ve ``/voice/speech``; devuelve cuántas veces se leyó."""
    reads: list[int] = []

    async def load() -> float | None:
        reads.append(1)
        return speed

    app.dependency_overrides[voice.get_voice_speed_loader] = lambda: load
    return reads


async def _free_limits() -> PlanLimits:
    """Loader de los topes para llamar a ``voice.speak`` directo: el plan gratuito."""
    return plan_limits(Plan.FREE, voice.get_settings())


def _use_plan(plan: Plan) -> None:
    """El plan que ven los endpoints de voz; los topes salen de la config parcheada."""

    async def load() -> PlanLimits:
        return plan_limits(plan, voice.get_settings())

    app.dependency_overrides[voice.get_voice_limits_loader] = lambda: load


def _use_settings(monkeypatch: pytest.MonkeyPatch, **overrides: object) -> None:
    settings = _settings(**overrides)
    monkeypatch.setattr("app.api.v1.voice.get_settings", lambda: settings)
    monkeypatch.setattr("app.core.ratelimit.get_settings", lambda: settings)


def _bearer(user_id: uuid.UUID | None = None) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user_id or uuid.uuid4()))}"}


def _client() -> httpx.AsyncClient:
    # raise_app_exceptions=False: un error que se escapa llega como el 500 del cliente.
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


async def _transcribe(
    stt: object,
    *,
    content: bytes | AsyncIterator[bytes] = _AUDIO,
    content_type: str | None = "audio/webm",
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    app.dependency_overrides[get_speech_to_text] = lambda: stt
    request_headers = dict(_bearer() if headers is None else headers)
    if content_type is not None:
        request_headers["Content-Type"] = content_type
    async with _client() as client:
        return await client.post(
            "/v1/voice/transcriptions", content=content, headers=request_headers
        )


async def _speak(
    tts: object, body: object = None, *, headers: dict[str, str] | None = None
) -> httpx.Response:
    app.dependency_overrides[get_text_to_speech] = lambda: tts
    payload = {"text": _SPEECH_TEXT} if body is None else body
    async with _client() as client:
        return await client.post(
            "/v1/voice/speech", json=payload, headers=_bearer() if headers is None else headers
        )


def _detail_code(response: httpx.Response) -> str:
    detail = response.json()["detail"]
    assert set(detail) == {"code", "message"}
    return str(detail["code"])


# ---------- auth ----------


async def test_transcription_requires_auth() -> None:
    stt = _RecordingSpeechToText()

    response = await _transcribe(stt, headers={})

    assert response.status_code == 401
    assert stt.calls == []


async def test_speech_requires_auth() -> None:
    tts = FakeTextToSpeech()

    response = await _speak(tts, headers={})

    assert response.status_code == 401
    assert tts.streams == []


# ---------- transcripción ----------


async def test_transcription_returns_the_text() -> None:
    stt = _RecordingSpeechToText()

    response = await _transcribe(stt)

    assert response.status_code == 200
    assert response.json() == {"text": _TRANSCRIPT}
    assert stt.calls == [("audio/webm", len(_AUDIO))]


@pytest.mark.parametrize(
    ("header", "normalized"),
    [
        ("audio/webm;codecs=opus", "audio/webm"),
        ("Audio/OGG; codecs=opus", "audio/ogg"),
        ("audio/mp4", "audio/mp4"),
        ("audio/m4a", "audio/m4a"),
        ("audio/x-m4a", "audio/x-m4a"),
        ("audio/mpeg", "audio/mpeg"),
        ("audio/wav", "audio/wav"),
        ("audio/x-wav", "audio/x-wav"),
    ],
)
async def test_transcription_accepts_the_allowlisted_types(header: str, normalized: str) -> None:
    stt = _RecordingSpeechToText()

    response = await _transcribe(stt, content_type=header)

    assert response.status_code == 200
    assert stt.calls == [(normalized, len(_AUDIO))]


async def test_empty_transcript_is_a_200() -> None:
    """Silencio: el texto vuelve vacío y decide el cliente."""

    class _Silent:
        async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
            return Transcription(text="")

    response = await _transcribe(_Silent())

    assert response.status_code == 200
    assert response.json() == {"text": ""}


@pytest.mark.parametrize(
    "content_type",
    ["application/octet-stream", "video/webm", "audio/flac", "multipart/form-data", None],
)
async def test_transcription_rejects_other_types_with_415(content_type: str | None) -> None:
    stt = _RecordingSpeechToText()

    response = await _transcribe(stt, content_type=content_type)

    assert response.status_code == 415
    assert _detail_code(response) == "unsupported_media_type"
    assert stt.calls == []


async def test_transcription_rejects_a_large_content_length_with_413() -> None:
    stt = _RecordingSpeechToText()
    store = InMemoryTokenStore()
    app.state.token_store = store

    response = await _transcribe(stt, content=b"a" * (_MAX_AUDIO + 1))

    assert response.status_code == 413
    assert _detail_code(response) == "audio_too_large"
    assert stt.calls == []
    # Rechazado por el header: no gastó cuota.
    assert vars(store)["_counters"] == {}


async def test_transcription_at_the_limit_is_accepted() -> None:
    stt = _RecordingSpeechToText()

    response = await _transcribe(stt, content=b"a" * _MAX_AUDIO)

    assert response.status_code == 200
    assert stt.calls == [("audio/webm", _MAX_AUDIO)]


async def test_transcription_stops_reading_a_stream_past_the_limit_with_413() -> None:
    """Sin ``Content-Length`` (chunked): corta apenas el stream supera el tope."""
    stt = _RecordingSpeechToText()
    pulled: list[int] = []

    async def chunks() -> AsyncIterator[bytes]:
        for index in range(100):
            pulled.append(index)
            yield b"a" * 256

    response = await _transcribe(stt, content=chunks())

    assert response.status_code == 413
    assert _detail_code(response) == "audio_too_large"
    assert stt.calls == []
    # 1024 bytes de tope / 256 por chunk: corta en el quinto, no lee los 100.
    assert len(pulled) < 10


async def test_transcription_rejects_an_empty_body_with_422() -> None:
    stt = _RecordingSpeechToText()

    response = await _transcribe(stt, content=b"")

    assert response.status_code == 422
    assert _detail_code(response) == "audio_empty"
    assert stt.calls == []


async def test_transcription_rate_limit_is_a_429(monkeypatch: pytest.MonkeyPatch) -> None:
    _use_settings(monkeypatch, VOICE_STT_MAX_REQUESTS=1, VOICE_STT_WINDOW_SECONDS=45)
    stt = _RecordingSpeechToText()
    headers = _bearer()

    first = await _transcribe(stt, headers=headers)
    second = await _transcribe(stt, headers=headers)

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.json() == {"detail": "demasiados intentos, intente mas tarde"}
    assert second.headers["retry-after"] == "45"
    assert len(stt.calls) == 1


async def test_transcription_off_is_a_503() -> None:
    response = await _transcribe(None)

    assert response.status_code == 503
    assert _detail_code(response) == "voice_disabled"


# ---------- errores del proveedor (los dos sentidos) ----------

_PROVIDER_ERRORS = [
    (LlmRateLimitError("HTTP 429", retry_after_s=2.5), 503, "voice_unavailable", "3"),
    (LlmRateLimitError("HTTP 429"), 503, "voice_unavailable", None),
    (LlmUnavailableError("HTTP 503"), 503, "voice_unavailable", None),
    (LlmTimeoutError("timeout HTTP"), 504, "voice_timeout", None),
    (LlmBadRequestError("HTTP 400"), 422, "voice_rejected", None),
    (LlmAuthError("HTTP 401"), 502, "voice_provider_error", None),
    (LlmProviderRejectedError("HTTP 404"), 502, "voice_provider_error", None),
    (LlmTransientError("respuesta malformada"), 502, "voice_provider_error", None),
]
_PROVIDER_ERROR_IDS = [
    "429-retry-after",
    "429",
    "caida",
    "timeout",
    "request-invalido",
    "credencial",
    "rechazo",
    "malformada",
]


@pytest.mark.parametrize(
    ("error", "status", "code", "retry_after"), _PROVIDER_ERRORS, ids=_PROVIDER_ERROR_IDS
)
async def test_transcription_maps_provider_errors(
    error: LlmError, status: int, code: str, retry_after: str | None
) -> None:
    response = await _transcribe(_RecordingSpeechToText(error=error))

    assert response.status_code == status
    assert _detail_code(response) == code
    assert response.headers.get("retry-after") == retry_after


@pytest.mark.parametrize(
    ("error", "status", "code", "retry_after"), _PROVIDER_ERRORS, ids=_PROVIDER_ERROR_IDS
)
async def test_speech_maps_provider_errors_before_streaming(
    error: LlmError, status: int, code: str, retry_after: str | None
) -> None:
    tts = _FailingTextToSpeech(error)

    response = await _speak(tts)

    assert response.status_code == status
    assert _detail_code(response) == code
    assert response.headers.get("retry-after") == retry_after
    assert response.headers["content-type"].startswith("application/json")
    assert tts.calls == 1


# ---------- síntesis ----------


async def test_speech_streams_the_audio_and_closes_the_provider_stream() -> None:
    tts = FakeTextToSpeech()

    response = await _speak(tts)

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["cache-control"] == "no-store"
    assert response.content == b"".join(FAKE_SPEECH_CHUNKS)
    [stream] = tts.streams
    assert stream.closed


async def test_speech_strips_the_text(monkeypatch: pytest.MonkeyPatch) -> None:
    received: list[str] = []

    class _Recording(FakeTextToSpeech):
        async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
            received.append(text)
            return await super().open_speech(text, speed=speed)

    response = await _speak(_Recording(), {"text": "  hola  "})

    assert response.status_code == 200
    assert received == ["hola"]


@pytest.mark.parametrize(
    "body",
    [
        {"text": ""},
        {"text": "   "},
        {},
        {"text": 42},
        {"text": "hola", "voice": "otra"},
        {"text": "a" * 4097},
    ],
    ids=["vacio", "en-blanco", "sin-text", "no-string", "campo-extra", "sobre-4096"],
)
async def test_speech_rejects_invalid_bodies_with_422(body: object) -> None:
    tts = FakeTextToSpeech()

    response = await _speak(tts, body)

    assert response.status_code == 422
    assert tts.streams == []


async def test_speech_rejects_text_over_the_configured_limit_with_422() -> None:
    tts = FakeTextToSpeech()

    response = await _speak(tts, {"text": "a" * (_MAX_CHARS + 1)})

    assert response.status_code == 422
    assert _detail_code(response) == "speech_too_long"
    assert tts.streams == []


async def test_speech_at_the_configured_limit_is_accepted() -> None:
    response = await _speak(FakeTextToSpeech(), {"text": "a" * _MAX_CHARS})

    assert response.status_code == 200


async def test_speech_rate_limit_is_a_429_per_direction(monkeypatch: pytest.MonkeyPatch) -> None:
    _use_settings(monkeypatch, VOICE_TTS_MAX_REQUESTS=1, VOICE_TTS_WINDOW_SECONDS=30)
    headers = _bearer()

    first = await _speak(FakeTextToSpeech(), headers=headers)
    second = await _speak(FakeTextToSpeech(), headers=headers)
    # La cuota de la síntesis no toca la de la transcripción.
    stt = await _transcribe(_RecordingSpeechToText(), headers=headers)

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.headers["retry-after"] == "30"
    assert stt.status_code == 200


async def test_speech_off_is_a_503() -> None:
    response = await _speak(None)

    assert response.status_code == 503
    assert _detail_code(response) == "voice_disabled"


async def test_a_cut_in_the_middle_ends_the_stream_and_closes_it(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """El 200 ya salió: el audio termina corto, el stream se cierra y el log lo dice."""
    tts = _CutTextToSpeech()

    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        response = await _speak(tts)

    assert response.status_code == 200
    assert response.content == b"ID3"
    [stream] = tts.streams
    assert stream.closed
    assert "outcome=LlmUnavailableError" in caplog.text


async def test_client_disconnect_closes_the_provider_stream(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """El cliente corta después del primer pedazo de audio: el stream del proveedor se
    cierra y el log dice ``aborted`` con los bytes que llegaron a salir."""
    tts = FakeTextToSpeech()
    sent: list[dict[str, object]] = []

    async def receive() -> dict[str, str]:
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        if message["type"] == "http.response.body" and sent:
            raise OSError("cliente desconectado")
        sent.append(message)

    scope = {"type": "http", "asgi": {"spec_version": "2.4"}, "method": "POST", "headers": []}
    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        response = await voice.speak(
            SpeechRequest(text="hola"),
            uuid.uuid4(),
            InMemoryTokenStore(),
            tts,
            _no_speed,
            _free_limits,
        )
        with contextlib.suppress(Exception):
            await response(scope, receive, send)  # type: ignore[arg-type]

    [stream] = tts.streams
    assert stream.closed
    lines = [r.getMessage() for r in caplog.records if r.name == "app.api.v1.voice"]
    assert len(lines) == 1
    assert "outcome=aborted" in lines[0]


# ---------- logs (regla #4a) ----------


async def test_logs_one_line_per_call_without_content(caplog: pytest.LogCaptureFixture) -> None:
    user_id = uuid.uuid4()
    headers = _bearer(user_id)

    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        stt_response = await _transcribe(_RecordingSpeechToText(), headers=headers)
        tts_response = await _speak(FakeTextToSpeech(), headers=headers)

    assert stt_response.json() == {"text": _TRANSCRIPT}
    assert tts_response.status_code == 200
    lines = [r.getMessage() for r in caplog.records if r.name == "app.api.v1.voice"]
    assert len(lines) == 2
    stt_line, tts_line = lines
    assert f"user={user_id}" in stt_line
    assert "direction=stt backend=fake" in stt_line
    assert f"bytes={len(_AUDIO)}" in stt_line
    assert "audio_seconds=2.50" in stt_line
    assert "latency_ms=" in stt_line
    assert "outcome=ok" in stt_line
    assert "direction=tts backend=fake" in tts_line
    assert f"chars={len(_SPEECH_TEXT)}" in tts_line
    assert f"bytes={len(b''.join(FAKE_SPEECH_CHUNKS))}" in tts_line
    assert "outcome=ok" in tts_line
    # Nunca el contenido: ni la transcripción, ni el texto, ni el audio.
    assert _TRANSCRIPT not in caplog.text
    assert _SPEECH_TEXT not in caplog.text
    assert "psicóloga" not in caplog.text
    assert "audio-sintetico" not in caplog.text


async def test_error_logs_carry_only_the_error_class(caplog: pytest.LogCaptureFixture) -> None:
    error = LlmAuthError("HTTP 401")

    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        await _transcribe(_RecordingSpeechToText(error=error))
        await _speak(_FailingTextToSpeech(error))

    lines = [r.getMessage() for r in caplog.records if r.name == "app.api.v1.voice"]
    assert len(lines) == 2
    assert all("outcome=LlmAuthError" in line for line in lines)
    assert all(r.levelno == logging.WARNING for r in caplog.records if r.name == voice.__name__)
    assert _TRANSCRIPT not in caplog.text
    assert _SPEECH_TEXT not in caplog.text


# ---------- wiring (lifespan y deps) ----------


def test_lifespan_builds_the_voice_clients() -> None:
    """Con los defaults (``fake``) el lifespan pone los Fakes y no abre un cliente HTTP."""
    with TestClient(app, raise_server_exceptions=True):
        assert isinstance(app.state.speech_to_text, FakeSpeechToText)
        assert isinstance(app.state.text_to_speech, FakeTextToSpeech)
        assert app.state.voice.http_client is None


def test_deps_without_voice_clients_read_as_off() -> None:
    """Sin lifespan (o con ``off``) las deps devuelven ``None``: el endpoint da 503."""
    request = Request({"type": "http", "app": FastAPI()})

    assert get_speech_to_text(request) is None
    assert get_text_to_speech(request) is None


async def test_client_gone_before_the_body_still_closes_the_provider_stream(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """El cliente cortó mientras se esperaban los headers del proveedor: el generador
    nunca arranca, pero el stream del proveedor se cierra igual y queda una línea de log."""
    tts = FakeTextToSpeech()

    async def receive() -> dict[str, str]:
        return {"type": "http.disconnect"}

    async def send(message: object) -> None:
        raise OSError("cliente desconectado")

    scope = {"type": "http", "asgi": {"spec_version": "2.4"}, "method": "POST", "headers": []}
    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        response = await voice.speak(
            SpeechRequest(text="hola"),
            uuid.uuid4(),
            InMemoryTokenStore(),
            tts,
            _no_speed,
            _free_limits,
        )
        with contextlib.suppress(Exception):
            await response(scope, receive, send)  # type: ignore[arg-type]

    [stream] = tts.streams
    assert stream.closed
    lines = [r.getMessage() for r in caplog.records if r.name == "app.api.v1.voice"]
    assert len(lines) == 1
    assert "outcome=aborted" in lines[0]


# ---------- cuota diaria (I2) ----------


class _SlowSpeechToText:
    """STT que no contesta a tiempo (para el plazo total)."""

    def __init__(self) -> None:
        self.calls = 0

    async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
        self.calls += 1
        await asyncio.sleep(30)
        raise AssertionError("el plazo total tenía que cortar antes")


class _SlowTextToSpeech:
    """TTS cuyo proveedor no manda los headers a tiempo."""

    def __init__(self) -> None:
        self.calls = 0

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        self.calls += 1
        await asyncio.sleep(30)
        raise AssertionError("el plazo total tenía que cortar antes")


class _SlowReserveStore(InMemoryTokenStore):
    """Store cuya PRIMERA reserva de cuota (un INCRBY positivo) tarda: simula un Redis
    lento justo entre la lectura del audio y la llamada al proveedor."""

    def __init__(self) -> None:
        super().__init__()
        self.reserved_once = False

    async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
        if key.startswith("voice:quota:") and amount > 0 and not self.reserved_once:
            self.reserved_once = True
            await asyncio.sleep(0.4)
        return await super().incr_with_ttl(key, ttl_seconds=ttl_seconds, amount=amount)


class _RedisDownStore(InMemoryTokenStore):
    """Store con Redis caído: ``incr_with_ttl`` devuelve 0 (fail-open)."""

    async def incr_with_ttl(self, key: str, *, ttl_seconds: int, amount: int = 1) -> int:
        return 0


def _voice_log_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "app.api.v1.voice"]


def _assert_quota_429(response: httpx.Response) -> None:
    assert response.status_code == 429
    assert _detail_code(response) == "voice_quota_exceeded"
    # Retry-After hasta la próxima medianoche de Buenos Aires: entre 1 s y un día.
    assert 1 <= int(response.headers["Retry-After"]) <= 24 * 60 * 60


async def test_transcription_charges_the_provider_seconds() -> None:
    user_id = uuid.uuid4()

    response = await _transcribe(_RecordingSpeechToText(seconds=2.5), headers=_bearer(user_id))

    assert response.status_code == 200
    # 2,5 s redondeados para arriba.
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 3


async def test_transcription_without_duration_charges_the_16kbps_estimate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sin duración del proveedor se carga ``bytes / 2000`` (16 kbit/s), para arriba."""
    _use_settings(monkeypatch, VOICE_MAX_AUDIO_BYTES=20_000)
    user_id = uuid.uuid4()

    response = await _transcribe(
        _RecordingSpeechToText(seconds=None), content=b"a" * 9000, headers=_bearer(user_id)
    )

    assert response.status_code == 200
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 5  # 4,5


async def test_transcription_over_the_daily_quota_is_a_429_until_midnight(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _use_settings(monkeypatch, VOICE_DAILY_AUDIO_SECONDS=3)
    stt = _RecordingSpeechToText(seconds=2.5)
    headers = _bearer()

    first = await _transcribe(stt, headers=headers)
    caplog.clear()
    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        second = await _transcribe(stt, headers=headers)

    assert first.status_code == 200
    _assert_quota_429(second)
    assert len(stt.calls) == 1  # el segundo no llegó al proveedor
    [line] = _voice_log_lines(caplog)
    assert "direction=stt" in line
    assert "outcome=quota_exceeded" in line


async def test_transcription_quota_is_per_user(monkeypatch: pytest.MonkeyPatch) -> None:
    _use_settings(monkeypatch, VOICE_DAILY_AUDIO_SECONDS=3)
    stt = _RecordingSpeechToText(seconds=2.5)

    await _transcribe(stt, headers=_bearer())
    other = await _transcribe(stt, headers=_bearer())

    assert other.status_code == 200


@pytest.mark.parametrize(
    "error",
    [
        LlmUnavailableError("HTTP 503"),
        LlmTimeoutError("timeout HTTP"),
        LlmAuthError("HTTP 401"),
        LlmBadRequestError("HTTP 400"),
    ],
)
async def test_a_failed_transcription_keeps_the_reservation(
    monkeypatch: pytest.MonkeyPatch, error: LlmError
) -> None:
    """El proveedor se llamó y falló: la reserva se queda (puede cobrarlo igual)."""
    _use_settings(monkeypatch, VOICE_MAX_AUDIO_BYTES=20_000)
    user_id = uuid.uuid4()

    response = await _transcribe(
        _RecordingSpeechToText(error=error), content=b"a" * 9000, headers=_bearer(user_id)
    )

    assert response.status_code >= 400
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 5


async def test_parallel_transcriptions_cannot_exceed_the_quota(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """10 pedidos en paralelo de ~1000 s estimados contra 1800: llega uno solo."""
    size = 1000 * 2000
    _use_settings(monkeypatch, VOICE_MAX_AUDIO_BYTES=size, VOICE_DAILY_AUDIO_SECONDS=1800)
    stt = _RecordingSpeechToText(seconds=None)
    user_id = uuid.uuid4()
    headers = _bearer(user_id)

    responses = await asyncio.gather(
        *(_transcribe(stt, content=b"a" * size, headers=headers) for _ in range(10))
    )

    codes = sorted(r.status_code for r in responses)
    assert codes == [200] + [429] * 9
    assert len(stt.calls) == 1
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 1000


async def test_speech_charges_the_characters() -> None:
    user_id = uuid.uuid4()

    response = await _speak(FakeTextToSpeech(), headers=_bearer(user_id))

    assert response.status_code == 200
    used = await speech_chars_used(app.state.token_store, user_id=str(user_id))
    assert used == len(_SPEECH_TEXT)


async def test_speech_over_the_daily_quota_is_a_429_until_midnight(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """El tope cuenta el texto de este pedido: el que lo pasaría ya se rechaza."""
    _use_settings(monkeypatch, VOICE_DAILY_SPEECH_CHARS=2 * len(_SPEECH_TEXT) - 1)
    tts = FakeTextToSpeech()
    headers = _bearer()

    first = await _speak(tts, headers=headers)
    caplog.clear()
    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        second = await _speak(tts, headers=headers)

    assert first.status_code == 200
    _assert_quota_429(second)
    assert len(tts.streams) == 1
    [line] = _voice_log_lines(caplog)
    assert "direction=tts" in line
    assert "outcome=quota_exceeded" in line
    assert _SPEECH_TEXT not in caplog.text


async def test_a_failed_speech_keeps_the_reservation() -> None:
    """El proveedor se llamó y falló: los caracteres reservados se quedan."""
    user_id = uuid.uuid4()

    response = await _speak(
        _FailingTextToSpeech(LlmUnavailableError("HTTP 503")), headers=_bearer(user_id)
    )

    assert response.status_code == 503
    used = await speech_chars_used(app.state.token_store, user_id=str(user_id))
    assert used == len(_SPEECH_TEXT)


async def test_a_rejected_speech_reservation_is_given_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """El pedido que no entra no llama al proveedor y no se queda con nada: uno más
    chico que sí entra pasa después."""
    _use_settings(monkeypatch, VOICE_DAILY_SPEECH_CHARS=len(_SPEECH_TEXT) + 5)
    tts = FakeTextToSpeech()
    user_id = uuid.uuid4()
    headers = _bearer(user_id)

    first = await _speak(tts, headers=headers)
    too_big = await _speak(tts, {"text": "x" * 10}, headers=headers)
    fits = await _speak(tts, {"text": "x" * 5}, headers=headers)

    assert first.status_code == 200
    _assert_quota_429(too_big)
    assert fits.status_code == 200
    assert len(tts.streams) == 2
    used = await speech_chars_used(app.state.token_store, user_id=str(user_id))
    assert used == len(_SPEECH_TEXT) + 5


async def test_a_transcription_that_never_reached_the_provider_gives_it_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """El plazo venció mientras se reservaba (Redis lento): el proveedor no se llama,
    la reserva se devuelve entera y sale 504."""
    _use_settings(monkeypatch, VOICE_REQUEST_DEADLINE_S=0.2)
    store = _SlowReserveStore()
    app.state.token_store = store
    stt = _RecordingSpeechToText()
    user_id = uuid.uuid4()

    response = await _transcribe(stt, headers=_bearer(user_id))

    assert response.status_code == 504
    assert _detail_code(response) == "voice_timeout"
    assert stt.calls == []
    assert store.reserved_once
    assert await stt_seconds_used(store, user_id=str(user_id)) == 0


async def test_quota_fails_open_when_redis_is_down(monkeypatch: pytest.MonkeyPatch) -> None:
    """Redis caído: el uso se lee como 0 y la voz sigue andando (como el rate-limit)."""
    _use_settings(monkeypatch, VOICE_DAILY_AUDIO_SECONDS=1, VOICE_DAILY_SPEECH_CHARS=1)
    app.state.token_store = _RedisDownStore()
    headers = _bearer()

    stt_responses = [await _transcribe(_RecordingSpeechToText(), headers=headers) for _ in "ab"]
    tts_response = await _speak(FakeTextToSpeech(), {"text": "a"}, headers=headers)

    assert [r.status_code for r in stt_responses] == [200, 200]
    assert tts_response.status_code == 200


# ---------- plazo total (I2 / M3) ----------


async def test_a_slow_upload_is_cut_with_408(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """La subida no termina dentro del plazo: 408, sin proveedor ni cuota."""
    _use_settings(monkeypatch, VOICE_REQUEST_DEADLINE_S=0.2)
    stt = _RecordingSpeechToText()
    user_id = uuid.uuid4()

    async def slow_chunks() -> AsyncIterator[bytes]:
        yield b"a" * 64
        await asyncio.sleep(30)
        yield b"a" * 64

    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        response = await _transcribe(stt, content=slow_chunks(), headers=_bearer(user_id))

    assert response.status_code == 408
    assert _detail_code(response) == "voice_upload_timeout"
    assert stt.calls == []
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 0
    [line] = _voice_log_lines(caplog)
    assert "outcome=upload_timeout" in line


async def test_a_slow_transcription_provider_is_cut_with_504(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _use_settings(monkeypatch, VOICE_REQUEST_DEADLINE_S=0.2)
    stt = _SlowSpeechToText()
    user_id = uuid.uuid4()

    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        response = await _transcribe(stt, headers=_bearer(user_id))

    assert response.status_code == 504
    assert _detail_code(response) == "voice_timeout"
    assert stt.calls == 1
    # El proveedor ya tenía el pedido: la reserva (1 s estimado) se queda.
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 1
    [line] = _voice_log_lines(caplog)
    assert "outcome=deadline" in line


async def test_a_slow_speech_provider_is_cut_with_504_before_the_stream(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _use_settings(monkeypatch, VOICE_REQUEST_DEADLINE_S=0.2)
    tts = _SlowTextToSpeech()
    user_id = uuid.uuid4()

    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        response = await _speak(tts, headers=_bearer(user_id))

    assert response.status_code == 504
    assert _detail_code(response) == "voice_timeout"
    assert tts.calls == 1
    # El proveedor ya tenía el pedido: los caracteres reservados se quedan.
    used = await speech_chars_used(app.state.token_store, user_id=str(user_id))
    assert used == len(_SPEECH_TEXT)
    [line] = _voice_log_lines(caplog)
    assert "direction=tts" in line
    assert "outcome=deadline" in line


# ---------- el cliente corta durante la subida (M1) ----------


async def test_client_disconnect_during_the_upload_is_not_a_500(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """El cliente corta a mitad del body: sin 500, sin proveedor, log
    ``client_disconnected``. Va por la app entera (con sus middlewares), por ASGI."""
    stt = _RecordingSpeechToText()
    app.dependency_overrides[get_speech_to_text] = lambda: stt
    user_id = uuid.uuid4()
    token = create_access_token(str(user_id))
    messages = iter(
        [
            {"type": "http.request", "body": b"a" * 100, "more_body": True},
            {"type": "http.disconnect"},
        ]
    )
    sent: list[dict[str, object]] = []

    async def receive() -> dict[str, object]:
        try:
            return next(messages)
        except StopIteration:
            # Después del corte, ASGI sigue devolviendo ``http.disconnect``.
            return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/voice/transcriptions",
        "raw_path": b"/v1/voice/transcriptions",
        "root_path": "",
        "query_string": b"",
        "headers": [
            (b"host", b"test"),
            (b"authorization", f"Bearer {token}".encode()),
            (b"content-type", b"audio/webm"),
        ],
        "client": ("127.0.0.1", 50000),
        "server": ("test", 80),
    }
    with caplog.at_level(logging.INFO, logger="app.api.v1.voice"):
        await asyncio.wait_for(app(scope, receive, send), timeout=5)  # type: ignore[arg-type]

    starts = [m for m in sent if m["type"] == "http.response.start"]
    assert [m["status"] for m in starts] == [499]
    assert stt.calls == []
    assert await stt_seconds_used(app.state.token_store, user_id=str(user_id)) == 0
    [line] = _voice_log_lines(caplog)
    assert "outcome=client_disconnected" in line
    assert "bytes=100" in line


async def test_the_provider_stream_closes_if_the_handoff_to_the_response_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Si algo falla (o cancela) entre ``open_speech`` y la respuesta, el stream del
    proveedor se cierra igual y no queda abierto hasta el GC."""
    tts = FakeTextToSpeech()

    def broken(*args: object, **kwargs: object) -> None:
        raise asyncio.CancelledError

    monkeypatch.setattr(voice, "_speech_response", broken)

    with pytest.raises(asyncio.CancelledError):
        await voice.speak(
            SpeechRequest(text="hola"),
            uuid.uuid4(),
            InMemoryTokenStore(),
            tts,
            _no_speed,
            _free_limits,
        )

    [stream] = tts.streams
    assert stream.closed


# ---------- velocidad de la voz (B7) ----------


async def test_speech_uses_the_saved_voice_speed() -> None:
    reads = _use_speed(1.2)
    tts = FakeTextToSpeech()

    response = await _speak(tts)

    assert response.status_code == 200
    assert tts.speeds == [1.2]
    assert reads == [1]


async def test_speech_without_a_saved_speed_asks_for_the_provider_default() -> None:
    tts = FakeTextToSpeech()

    response = await _speak(tts)

    assert response.status_code == 200
    assert tts.speeds == [None]


async def test_speech_does_not_read_the_speed_when_rate_limited(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """La lectura de la base corre después de los chequeos baratos: un 429 no la toca."""
    _use_settings(monkeypatch, VOICE_TTS_MAX_REQUESTS=1, VOICE_TTS_WINDOW_SECONDS=30)
    headers = _bearer()
    await _speak(FakeTextToSpeech(), headers=headers)
    reads = _use_speed(1.1)

    second = await _speak(FakeTextToSpeech(), headers=headers)

    assert second.status_code == 429
    assert reads == []


async def test_speed_loader_falls_back_when_the_db_fails() -> None:
    """Si la base falla al leer el ajuste, la voz sale a la velocidad del proveedor."""
    session = MagicMock()
    session.get = AsyncMock(side_effect=OperationalError("select", {}, Exception("caída")))
    session.close = AsyncMock()

    load = voice.get_voice_speed_loader(session, uuid.uuid4())

    assert await load() is None
    session.close.assert_awaited_once()


async def test_speed_loader_falls_back_on_any_error() -> None:
    """No solo los de SQLAlchemy: cualquier error deja la velocidad normal."""
    session = MagicMock()
    session.get = AsyncMock(side_effect=RuntimeError("pool agotado"))
    session.close = AsyncMock()

    assert await voice.get_voice_speed_loader(session, uuid.uuid4())() is None
    session.close.assert_awaited_once()


async def test_speed_loader_gives_up_when_the_db_is_slow(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Si la base tarda, la voz sale a la velocidad normal en vez de esperarla."""
    monkeypatch.setattr(voice, "_SPEED_READ_TIMEOUT_S", 0.01)

    async def _slow_get(*_args: object) -> object:
        await asyncio.sleep(5)
        raise AssertionError("el timeout tenía que cortar antes")

    session = MagicMock()
    session.get = _slow_get
    session.close = AsyncMock()

    with caplog.at_level(logging.WARNING, logger="app.api.v1.voice"):
        assert await voice.get_voice_speed_loader(session, uuid.uuid4())() is None

    assert "TimeoutError" in caplog.text
    session.close.assert_awaited_once()


async def test_speed_loader_reads_and_caps_the_preference() -> None:
    session = MagicMock()
    session.close = AsyncMock()
    session.get = AsyncMock(return_value=SimpleNamespace(preferences={"voice_speed": 2}))
    assert await voice.get_voice_speed_loader(session, uuid.uuid4())() == 1.3
    # La conexión vuelve al pool antes de que arranque el audio.
    session.close.assert_awaited_once()

    session.get = AsyncMock(return_value=None)
    assert await voice.get_voice_speed_loader(session, uuid.uuid4())() is None


# ---------- topes por plan (ADR-043) ----------


async def test_premium_transcription_uses_the_premium_quota(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con Premium el tope del STT es ``PREMIUM_VOICE_DAILY_AUDIO_SECONDS``: el segundo
    pedido, que con el tope gratuito daría 429, pasa."""
    _use_settings(monkeypatch, VOICE_DAILY_AUDIO_SECONDS=3, PREMIUM_VOICE_DAILY_AUDIO_SECONDS=10)
    _use_plan(Plan.PREMIUM)
    stt = _RecordingSpeechToText(seconds=2.5)
    headers = _bearer()

    first = await _transcribe(stt, headers=headers)
    second = await _transcribe(stt, headers=headers)

    assert first.status_code == 200
    assert second.status_code == 200


async def test_premium_speech_uses_the_premium_quota(monkeypatch: pytest.MonkeyPatch) -> None:
    _use_settings(
        monkeypatch,
        VOICE_DAILY_SPEECH_CHARS=2 * len(_SPEECH_TEXT) - 1,
        PREMIUM_VOICE_DAILY_SPEECH_CHARS=10 * len(_SPEECH_TEXT),
    )
    _use_plan(Plan.PREMIUM)
    tts = FakeTextToSpeech()
    headers = _bearer()

    first = await _speak(tts, headers=headers)
    second = await _speak(tts, headers=headers)

    assert first.status_code == 200
    assert second.status_code == 200


async def test_limits_loader_reads_the_plan_and_closes_the_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = _settings()
    monkeypatch.setattr("app.api.v1.voice.get_settings", lambda: settings)
    session = MagicMock()
    session.close = AsyncMock()

    session.scalar = AsyncMock(return_value=datetime(2999, 1, 1, tzinfo=UTC))
    limits = await voice.get_voice_limits_loader(session, uuid.uuid4())()
    assert limits == plan_limits(Plan.PREMIUM, settings)
    session.close.assert_awaited_once()

    session.scalar = AsyncMock(return_value=None)
    assert await voice.get_voice_limits_loader(session, uuid.uuid4())() == plan_limits(
        Plan.FREE, settings
    )


async def test_limits_loader_falls_back_to_free_when_the_db_fails(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Si la base falla, los topes gratuitos (los de siempre): la voz no se cae."""
    settings = _settings()
    monkeypatch.setattr("app.api.v1.voice.get_settings", lambda: settings)
    session = MagicMock()
    session.scalar = AsyncMock(side_effect=OperationalError("select", {}, Exception("caída")))
    session.close = AsyncMock()

    with caplog.at_level(logging.WARNING, logger="app.api.v1.voice"):
        limits = await voice.get_voice_limits_loader(session, uuid.uuid4())()

    assert limits == plan_limits(Plan.FREE, settings)
    assert "OperationalError" in caplog.text
    session.close.assert_awaited_once()
