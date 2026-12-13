"""Clientes de voz contra la API de audio de OpenAI (ADR-029).

- ``OpenAISpeechToText``: ``POST {base_url}/audio/transcriptions`` en multipart (el
  audio en ``file``, con el nombre y el tipo del audio, más ``model``, ``language`` y
  ``response_format=json``). La respuesta trae ``text`` y ``usage``: con
  ``{"type": "duration", "seconds": N}`` se toman los segundos; con uso en tokens,
  ``audio_seconds`` queda en ``None``.
- ``OpenAITextToSpeech``: ``POST {base_url}/audio/speech`` con JSON ``{model, input,
  voice, instructions, response_format: "mp3"}`` (más ``speed`` si se pidió una velocidad
  distinta de la normal) y el audio en streaming, ``audio/mpeg``.
  ``instructions`` no se manda si está vacío ni con la familia ``tts-1`` (``tts-1``,
  ``tts-1-hd`` y sus snapshots fechados), que no lo soporta (``_accepts_instructions``).

Credencial como ``Authorization: Bearer`` (``BearerAuth``). Reciben el
``httpx.AsyncClient`` por constructor (compartido entre la voz, lo cierra la factory),
así que se testean con ``httpx.MockTransport`` sin red. Los errores HTTP y de red se
mapean a la taxonomía ``LlmError`` (``_http``); no reintentan.

Regla #4a: no loguean nada, y ninguna excepción lleva el audio, el texto, la URL ni la
credencial.
"""

from __future__ import annotations

from typing import Any

import httpx
from pydantic import SecretStr

from app.core.urls import validated_base_url
from app.llm.clients.providers._http import BearerAuth
from app.llm.clients.providers._voice import (
    open_audio_stream,
    optional_seconds,
    post_transcription,
    required_secret,
    required_text,
    transcript_text,
)
from app.llm.clients.voice import SpeechStream, Transcription

_TRANSCRIPTIONS_PATH = "/audio/transcriptions"
_SPEECH_PATH = "/audio/speech"
# La familia de TTS de OpenAI que no acepta ``instructions`` (``tts-1``, ``tts-1-hd``,
# ``tts-1-1106``, ``tts-1-hd-1106``, ...): con esos el campo se omite en vez de mandarlo
# y arriesgar un 400.
_TTS_1_FAMILY = "tts-1"
# Rango de ``speed`` que acepta ``/audio/speech`` (1.0 es la normal).
_SPEED_MIN = 0.25
_SPEED_MAX = 4.0


def _accepts_instructions(model: str) -> bool:
    """``False`` para la familia ``tts-1`` (por prefijo, con sus snapshots fechados)."""
    return not (model == _TTS_1_FAMILY or model.startswith(f"{_TTS_1_FAMILY}-"))


class OpenAISpeechToText:
    """Implementa ``SpeechToText`` contra ``/audio/transcriptions`` de OpenAI."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: SecretStr,
        http_client: httpx.AsyncClient,
        model: str,
        language: str,
        timeout_s: float = 30.0,
    ) -> None:
        self._base_url = validated_base_url(base_url)
        self._auth = BearerAuth(required_secret(api_key, what="voz"))
        self._http = http_client
        self._model = required_text(model, what="un modelo de transcripción")
        self._language = required_text(language, what="un idioma")
        self._timeout_s = timeout_s

    def __repr__(self) -> str:
        return f"OpenAISpeechToText(model={self._model!r})"

    async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
        """El texto del audio y, si el uso es por duración, sus segundos."""
        body = await post_transcription(
            self._http,
            url=f"{self._base_url}{_TRANSCRIPTIONS_PATH}",
            auth=self._auth,
            audio=audio,
            content_type=content_type,
            fields={
                "model": self._model,
                "language": self._language,
                "response_format": "json",
            },
            timeout_s=self._timeout_s,
        )
        return Transcription(text=transcript_text(body), audio_seconds=_usage_seconds(body))


class OpenAITextToSpeech:
    """Implementa ``TextToSpeech`` contra ``/audio/speech`` de OpenAI, en MP3."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: SecretStr,
        http_client: httpx.AsyncClient,
        model: str,
        voice: str,
        instructions: str = "",
        timeout_s: float = 30.0,
    ) -> None:
        self._base_url = validated_base_url(base_url)
        self._auth = BearerAuth(required_secret(api_key, what="voz"))
        self._http = http_client
        self._model = required_text(model, what="un modelo de síntesis")
        self._voice = required_text(voice, what="una voz")
        self._instructions = instructions.strip()
        self._timeout_s = timeout_s

    def __repr__(self) -> str:
        return f"OpenAITextToSpeech(model={self._model!r}, voice={self._voice!r})"

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        """Pide el MP3 de ``text`` y lo devuelve en streaming, con los headers ya OK.

        ``speed`` va como ``speed``, acotado a ``[_SPEED_MIN, _SPEED_MAX]``; con ``None`` o
        1.0 no se manda.
        """
        payload: dict[str, Any] = {
            "model": self._model,
            "input": text,
            "voice": self._voice,
            "response_format": "mp3",
        }
        if self._instructions and _accepts_instructions(self._model):
            payload["instructions"] = self._instructions
        if speed is not None and speed != 1.0:
            payload["speed"] = min(max(speed, _SPEED_MIN), _SPEED_MAX)
        request = self._http.build_request(
            "POST",
            f"{self._base_url}{_SPEECH_PATH}",
            json=payload,
            timeout=self._timeout_s,
        )
        return await open_audio_stream(self._http, request, auth=self._auth)


def _usage_seconds(body: Any) -> float | None:
    """Los segundos de ``usage`` si el proveedor cobró por duración; si no, ``None``."""
    usage = body.get("usage") if isinstance(body, dict) else None
    if not isinstance(usage, dict) or usage.get("type") != "duration":
        return None
    return optional_seconds(usage.get("seconds"))
