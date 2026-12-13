"""Clientes de voz contra la API de ElevenLabs (ADR-029).

- ``ElevenLabsSpeechToText``: ``POST {base_url}/speech-to-text`` en multipart (el audio
  en ``file``, más ``model_id``, ``language_code`` y ``tag_audio_events=false``). La
  respuesta trae ``text`` y, si la informa, ``audio_duration_secs``.
- ``ElevenLabsTextToSpeech``: ``POST {base_url}/text-to-speech/{voice_id}/stream`` con
  ``?output_format=mp3_44100_128`` y JSON ``{text, model_id}`` (más
  ``voice_settings.speed`` si se pidió una velocidad distinta de la normal); el audio
  llega en streaming, ``audio/mpeg``.

Credencial en el header ``xi-api-key`` (``XiApiKeyAuth``). Reciben el
``httpx.AsyncClient`` por constructor (compartido entre la voz, lo cierra la factory),
así que se testean con ``httpx.MockTransport`` sin red. Los errores HTTP y de red se
mapean a la taxonomía ``LlmError`` (``_http``); no reintentan.

Regla #4a: no loguean nada, y ninguna excepción lleva el audio, el texto, la URL ni la
credencial.
"""

from __future__ import annotations

from urllib.parse import quote

import httpx
from pydantic import SecretStr

from app.core.urls import validated_base_url
from app.llm.clients.providers._voice import (
    XiApiKeyAuth,
    open_audio_stream,
    optional_seconds,
    post_transcription,
    required_secret,
    required_text,
    transcript_text,
)
from app.llm.clients.voice import SpeechStream, Transcription

_TRANSCRIPTIONS_PATH = "/speech-to-text"
_SPEECH_PATH = "/text-to-speech/{voice_id}/stream"
# MP3 a 44,1 kHz y 128 kbps: lo que reproduce cualquier navegador y mobile.
_OUTPUT_FORMAT = "mp3_44100_128"
# Rango de ``voice_settings.speed`` que acepta ElevenLabs (1.0 es la normal): más angosto
# que el deslizador de «Vos → Voz», así que 1.3 sale como 1.2.
_SPEED_MIN = 0.7
_SPEED_MAX = 1.2


class ElevenLabsSpeechToText:
    """Implementa ``SpeechToText`` contra ``/speech-to-text`` de ElevenLabs."""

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
        self._auth = XiApiKeyAuth(required_secret(api_key, what="voz"))
        self._http = http_client
        self._model = required_text(model, what="un modelo de transcripción")
        self._language = required_text(language, what="un idioma")
        self._timeout_s = timeout_s

    def __repr__(self) -> str:
        return f"ElevenLabsSpeechToText(model={self._model!r})"

    async def transcribe(self, audio: bytes, *, content_type: str) -> Transcription:
        """El texto del audio y, si el proveedor la informa, su duración."""
        body = await post_transcription(
            self._http,
            url=f"{self._base_url}{_TRANSCRIPTIONS_PATH}",
            auth=self._auth,
            audio=audio,
            content_type=content_type,
            # ``tag_audio_events=false``: sin marcas como "(risas)" en el texto; lo que
            # vuelve es solo lo dicho, que después va al chat como un mensaje escrito.
            #
            # Retención: ElevenLabs GUARDA el audio y la transcripción por defecto, y acá
            # NO se manda ``enable_logging=false`` (el modo sin retención) a propósito:
            # la retención del proveedor se resuelve en el contrato y en la evaluación
            # de proveedores, no en el código.
            fields={
                "model_id": self._model,
                "language_code": self._language,
                "tag_audio_events": "false",
            },
            timeout_s=self._timeout_s,
        )
        seconds = body.get("audio_duration_secs") if isinstance(body, dict) else None
        return Transcription(text=transcript_text(body), audio_seconds=optional_seconds(seconds))


class ElevenLabsTextToSpeech:
    """Implementa ``TextToSpeech`` contra ``/text-to-speech/{voice_id}/stream``, en MP3."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: SecretStr,
        http_client: httpx.AsyncClient,
        model: str,
        voice_id: str,
        timeout_s: float = 30.0,
    ) -> None:
        self._base_url = validated_base_url(base_url)
        self._auth = XiApiKeyAuth(required_secret(api_key, what="voz"))
        self._http = http_client
        self._model = required_text(model, what="un modelo de síntesis")
        # El id va en el path: se escapa para que no pueda cambiar la ruta.
        self._voice_id = quote(required_text(voice_id, what="el id de una voz"), safe="")
        self._timeout_s = timeout_s

    def __repr__(self) -> str:
        return f"ElevenLabsTextToSpeech(model={self._model!r})"

    async def open_speech(self, text: str, *, speed: float | None = None) -> SpeechStream:
        """Pide el MP3 de ``text`` y lo devuelve en streaming, con los headers ya OK.

        ``speed`` va en ``voice_settings.speed``, acotado a ``[_SPEED_MIN, _SPEED_MAX]``;
        con ``None`` o 1.0 no se manda ``voice_settings`` (quedan los de la voz).
        """
        path = _SPEECH_PATH.format(voice_id=self._voice_id)
        payload: dict[str, object] = {"text": text, "model_id": self._model}
        if speed is not None and speed != 1.0:
            payload["voice_settings"] = {"speed": min(max(speed, _SPEED_MIN), _SPEED_MAX)}
        request = self._http.build_request(
            "POST",
            f"{self._base_url}{path}",
            params={"output_format": _OUTPUT_FORMAT},
            json=payload,
            timeout=self._timeout_s,
        )
        return await open_audio_stream(self._http, request, auth=self._auth)
