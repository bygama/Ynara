"""Schemas HTTP de ``/v1/voice`` (ADR-029).

Contrato wire de los dos endpoints de voz. Heredan ``YnaraBaseModel`` (strict,
``extra='forbid'``).

- ``SpeechRequest``: el texto a sintetizar. Sin espacios alrededor, de 1 a
  ``VOICE_SPEECH_CHARS_LIMIT`` (4096) caracteres: el techo estático del schema. El
  tope configurable (``VOICE_MAX_SPEECH_CHARS``, <= 4096) lo aplica el endpoint.
- ``TranscriptionOut``: el texto transcripto (puede ser vacío: decide el cliente).

El audio de la transcripción no tiene schema: viaja como el body crudo del request.
"""

from __future__ import annotations

from pydantic import ConfigDict, Field

from app.core.voice_providers import VOICE_SPEECH_CHARS_LIMIT
from app.schemas.base import YnaraBaseModel


class SpeechRequest(YnaraBaseModel):
    """Body de ``POST /v1/voice/speech``: el texto que Ynara va a decir.

    Pydantic suma esta config a la de ``YnaraBaseModel``: el texto llega sin espacios
    alrededor, así uno en blanco cuenta como vacío (422).
    """

    model_config = ConfigDict(str_strip_whitespace=True)

    text: str = Field(min_length=1, max_length=VOICE_SPEECH_CHARS_LIMIT)


class TranscriptionOut(YnaraBaseModel):
    """Respuesta de ``POST /v1/voice/transcriptions``: el texto del audio."""

    text: str
