"""Tests de los clientes de voz independientes del proveedor y de su factory (ADR-029).

Cubren los Fakes (sin red), ``SpeechStream`` (iteración y cierre idempotente),
``Transcription`` (el ``repr`` no muestra el texto), el nombre del archivo por tipo de
audio y ``build_voice_clients``: cada sentido por su backend, ``off`` sin cliente, un
solo ``httpx.AsyncClient`` compartido cuando hay proveedor y su cierre.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

import pytest

from app.core.config import Settings
from app.core.llm_protocol import SpeechToTextProtocol, TextToSpeechProtocol
from app.llm.clients.factory import build_voice_clients
from app.llm.clients.providers.voice_elevenlabs import (
    ElevenLabsSpeechToText,
    ElevenLabsTextToSpeech,
)
from app.llm.clients.providers.voice_openai import OpenAISpeechToText, OpenAITextToSpeech
from app.llm.clients.voice import (
    FAKE_SPEECH_CHUNKS,
    FAKE_TRANSCRIPT,
    FakeSpeechToText,
    FakeTextToSpeech,
    SpeechStream,
    SpeechToText,
    TextToSpeech,
    Transcription,
    audio_filename,
)


def _settings(**overrides: object) -> Settings:
    kwargs: dict[str, object] = {
        "_env_file": None,
        "DATABASE_URL": "postgresql://test:test@localhost/test",
        "REDIS_URL": "redis://localhost:6379/0",
        "JWT_SECRET": "x" * 40,
    }
    kwargs.update(overrides)
    return Settings(**kwargs)  # type: ignore[arg-type]


_OPENAI = {"VOICE_OPENAI_API_KEY": "sk-test-voz-openai"}
_ELEVEN = {"VOICE_ELEVENLABS_API_KEY": "xi-test-voz", "VOICE_ELEVENLABS_VOICE_ID": "voz123"}


# ---------- Fakes ----------


async def test_fake_speech_to_text_returns_a_fixed_sentence() -> None:
    stt = FakeSpeechToText()

    result = await stt.transcribe(b"audio", content_type="audio/webm")

    assert result == Transcription(text=FAKE_TRANSCRIPT, audio_seconds=None)
    assert stt.calls == 1
    assert isinstance(stt, SpeechToText)
    assert isinstance(stt, SpeechToTextProtocol)


async def test_fake_text_to_speech_streams_fixed_mp3_bytes() -> None:
    tts = FakeTextToSpeech()

    stream = await tts.open_speech("hola")

    assert stream.media_type == "audio/mpeg"
    assert [chunk async for chunk in stream] == list(FAKE_SPEECH_CHUNKS)
    await stream.aclose()
    assert tts.streams == [stream]
    assert stream.closed
    assert isinstance(tts, TextToSpeech)
    assert isinstance(tts, TextToSpeechProtocol)


# ---------- SpeechStream / Transcription ----------


async def test_speech_stream_aclose_is_idempotent_and_closes_the_iterator() -> None:
    closes: list[str] = []

    async def chunks() -> AsyncIterator[bytes]:
        try:
            yield b"uno"
            yield b"dos"
        finally:
            closes.append("iterador")

    async def on_close() -> None:
        closes.append("respuesta")

    stream = SpeechStream(media_type="audio/mpeg", chunks=chunks(), on_close=on_close)
    iterator = aiter(stream)
    assert await anext(iterator) == b"uno"

    await stream.aclose()
    await stream.aclose()

    assert closes == ["iterador", "respuesta"]


def test_transcription_repr_hides_the_text() -> None:
    transcription = Transcription(text="mi diagnóstico es privado", audio_seconds=1.5)

    assert "diagnóstico" not in repr(transcription)
    assert repr(transcription) == "Transcription(chars=25, audio_seconds=1.5)"


@pytest.mark.parametrize(
    ("content_type", "filename"),
    [("audio/webm", "audio.webm"), ("audio/mpeg", "audio.mp3"), ("audio/flac", "audio.bin")],
)
def test_audio_filename_by_content_type(content_type: str, filename: str) -> None:
    assert audio_filename(content_type) == filename


# ---------- factory ----------


def test_default_voice_is_fake_without_http_client() -> None:
    voice = build_voice_clients(_settings())

    assert isinstance(voice.speech_to_text, FakeSpeechToText)
    assert isinstance(voice.text_to_speech, FakeTextToSpeech)
    assert voice.http_client is None


def test_off_builds_no_client() -> None:
    voice = build_voice_clients(_settings(VOICE_STT_BACKEND="off", VOICE_TTS_BACKEND="off"))

    assert voice.speech_to_text is None
    assert voice.text_to_speech is None
    assert voice.http_client is None


def test_openai_for_both_directions() -> None:
    voice = build_voice_clients(
        _settings(VOICE_STT_BACKEND="openai", VOICE_TTS_BACKEND="openai", **_OPENAI)
    )

    assert isinstance(voice.speech_to_text, OpenAISpeechToText)
    assert isinstance(voice.text_to_speech, OpenAITextToSpeech)
    assert voice.http_client is not None


def test_elevenlabs_for_both_directions() -> None:
    voice = build_voice_clients(
        _settings(VOICE_STT_BACKEND="elevenlabs", VOICE_TTS_BACKEND="elevenlabs", **_ELEVEN)
    )

    assert isinstance(voice.speech_to_text, ElevenLabsSpeechToText)
    assert isinstance(voice.text_to_speech, ElevenLabsTextToSpeech)


async def test_mixed_providers_share_one_http_client_closed_once() -> None:
    """OpenAI para transcribir y ElevenLabs para hablar: un solo ``httpx.AsyncClient``."""
    voice = build_voice_clients(
        _settings(VOICE_STT_BACKEND="openai", VOICE_TTS_BACKEND="elevenlabs", **_OPENAI, **_ELEVEN)
    )

    assert isinstance(voice.speech_to_text, OpenAISpeechToText)
    assert isinstance(voice.text_to_speech, ElevenLabsTextToSpeech)
    http = voice.http_client
    assert http is not None
    assert vars(voice.speech_to_text)["_http"] is http
    assert vars(voice.text_to_speech)["_http"] is http

    await voice.aclose()

    assert http.is_closed


def test_one_provider_and_one_off() -> None:
    voice = build_voice_clients(
        _settings(VOICE_STT_BACKEND="openai", VOICE_TTS_BACKEND="off", **_OPENAI)
    )

    assert isinstance(voice.speech_to_text, OpenAISpeechToText)
    assert voice.text_to_speech is None
    assert voice.http_client is not None


async def test_aclose_without_http_client_is_a_noop() -> None:
    await build_voice_clients(_settings()).aclose()
