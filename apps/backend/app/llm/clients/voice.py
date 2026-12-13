"""Clientes de voz: Protocols + Fakes deterministas (ADR-029).

``SpeechToText`` (audio a texto) y ``TextToSpeech`` (texto a audio) son los contratos
que consume ``app/api/v1/voice.py`` sin saber qué proveedor atiende. Espejan el estilo
de ``EmbeddingClient``: ``runtime_checkable``, async, sin herencia, inyectables. Los
clientes reales viven en ``providers/`` (``voice_openai.py`` y ``voice_elevenlabs.py``,
regla #4b); la factory (``build_voice_clients``) elige por ``VOICE_STT_BACKEND`` y
``VOICE_TTS_BACKEND``.

El audio es efímero (ADR-029 D2): ningún cliente lo guarda, lo loguea ni lo pone en una
excepción. ``Transcription`` lleva el texto y el uso (segundos de audio), y su ``repr``
no muestra el texto.
"""

from __future__ import annotations

import inspect
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Protocol, runtime_checkable

# Tipo de contenido del audio entrante -> extensión del archivo que se le manda al
# proveedor (algunos deciden el formato por la extensión del nombre). Es también la
# allowlist del endpoint de transcripción: otro tipo es un 415.
AUDIO_EXTENSIONS: Mapping[str, str] = MappingProxyType(
    {
        "audio/webm": "webm",
        "audio/ogg": "ogg",
        "audio/mp4": "mp4",
        "audio/m4a": "m4a",
        "audio/x-m4a": "m4a",
        "audio/mpeg": "mp3",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
    }
)

# El audio sintetizado sale siempre en MP3 (se le pide así a cada proveedor).
SPEECH_MEDIA_TYPE = "audio/mpeg"

# Lo que devuelven los Fakes. Texto sintético, nunca de un usuario.
FAKE_TRANSCRIPT = "Hola Ynara, ¿qué tengo para hoy?"
FAKE_SPEECH_CHUNKS: tuple[bytes, ...] = (b"ID3", b"\x00fake", b"-mp3")


def audio_filename(content_type: str) -> str:
    """Nombre del archivo que viaja en el multipart, con la extensión del tipo.

    ``content_type`` ya viene normalizado (sin parámetros, en minúsculas). Un tipo
    fuera de la allowlist cae en ``audio.bin``: el endpoint no lo deja pasar, así que
    solo pasa si se llama al cliente directo.
    """
    return f"audio.{AUDIO_EXTENSIONS.get(content_type, 'bin')}"


@dataclass(frozen=True, slots=True)
class Transcription:
    """Resultado del STT: el texto y los segundos de audio que cobró el proveedor.

    ``audio_seconds`` es ``None`` si el proveedor no informa la duración (o informa el
    uso en tokens). Regla #4a: el ``repr`` muestra el largo del texto, nunca el texto.
    """

    text: str
    audio_seconds: float | None = None

    def __repr__(self) -> str:
        return f"Transcription(chars={len(self.text)}, audio_seconds={self.audio_seconds!r})"


@dataclass(slots=True, eq=False)
class SpeechStream:
    """Audio sintetizado en curso: el tipo de contenido y los bytes, a medida que llegan.

    Se itera una sola vez (``async for chunk in stream``). ``aclose()`` libera la
    respuesta del proveedor y es idempotente: el endpoint la llama al terminar de
    mandar el audio, también si el cliente cortó en el medio.
    """

    media_type: str
    chunks: AsyncIterator[bytes]
    on_close: Callable[[], Awaitable[None]] | None = None
    _closed: bool = field(default=False, init=False)

    def __aiter__(self) -> AsyncIterator[bytes]:
        return self.chunks

    @property
    def closed(self) -> bool:
        """``True`` después del primer ``aclose()``."""
        return self._closed

    async def aclose(self) -> None:
        """Cierra el iterador y la respuesta del proveedor (una sola vez)."""
        if self._closed:
            return
        self._closed = True
        try:
            closer = getattr(self.chunks, "aclose", None)
            if closer is not None:
                result = closer()
                if inspect.isawaitable(result):
                    await result
        finally:
            if self.on_close is not None:
                await self.on_close()


@runtime_checkable
class SpeechToText(Protocol):
    """Contrato del cliente de STT: audio entero a texto."""

    async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
        """Transcribe ``audio`` (de tipo ``content_type``, ya normalizado)."""
        ...


@runtime_checkable
class TextToSpeech(Protocol):
    """Contrato del cliente de TTS: texto a audio en streaming.

    ``open_speech`` manda el request y espera los headers de la respuesta antes de
    volver: un error del proveedor sale acá como ``LlmError``, antes de que el
    endpoint empiece a responder, y nunca como un 200 con el stream cortado.
    """

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        """Abre la síntesis de ``text``; el audio se lee iterando el ``SpeechStream``.

        ``speed`` es la velocidad pedida (1.0 = normal; la acota cada cliente al rango de
        su proveedor). ``None`` o 1.0: no se manda, va la del proveedor.
        """
        ...


class FakeSpeechToText:
    """Implementa ``SpeechToText`` sin red: siempre la misma frase (dev y CI).

    No guarda el audio ni lo mira: solo cuenta las llamadas (``calls``), para que los
    tests verifiquen que se transcribió.
    """

    def __init__(self, *, text: str = FAKE_TRANSCRIPT) -> None:
        self._text = text
        self.calls = 0

    async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
        self.calls += 1
        return Transcription(text=self._text, audio_seconds=None)


class FakeTextToSpeech:
    """Implementa ``TextToSpeech`` sin red: unos bytes fijos con ``audio/mpeg``.

    No guarda el texto. ``streams`` acumula los ``SpeechStream`` abiertos, para que los
    tests verifiquen que el endpoint los cierra, y ``speeds`` la velocidad pedida en cada
    llamada.
    """

    def __init__(self, *, chunks: tuple[bytes, ...] = FAKE_SPEECH_CHUNKS) -> None:
        self._chunks = chunks
        self.streams: list[SpeechStream] = []
        self.speeds: list[float | None] = []

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        self.speeds.append(speed)
        stream = SpeechStream(media_type=SPEECH_MEDIA_TYPE, chunks=self._iterate())
        self.streams.append(stream)
        return stream

    async def _iterate(self) -> AsyncIterator[bytes]:
        for chunk in self._chunks:
            yield chunk
