"""Configuración de la voz por API: validación de los ``VOICE_*`` (ADR-029).

Módulo hermano de ``app/core/config.py``, como ``llm_providers.py`` para el chat y los
embeddings: ``Settings`` declara los campos ``VOICE_*`` y delega acá la lógica de
validación, así ``config.py`` queda acotado.

- ``VoiceBackend``: qué atiende cada sentido de la voz. ``off`` apaga el endpoint (503
  ``voice_disabled``), ``fake`` es el cliente determinista sin red de dev y CI, y
  ``openai`` / ``elevenlabs`` son los proveedores por API. STT (audio a texto) y TTS
  (texto a audio) se eligen por separado: se puede transcribir con uno y sintetizar
  con otro.
- ``validated_voice_base_url``: la URL base de un proveedor de voz (vacía es sin URL).
- ``validate_voice_config``: el fail-fast del arranque.

No hace red: solo valida texto. Los errores nombran las variables que faltan, nunca un
valor (las credenciales son secretas, regla #2).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

from app.core.urls import validated_base_url

if TYPE_CHECKING:
    from app.core.config import Settings

# Qué atiende un sentido de la voz (STT o TTS).
VoiceBackend = Literal["off", "fake", "openai", "elevenlabs"]

# Backends que hablan con un proveedor por API (los que piden credencial).
VOICE_API_BACKENDS: frozenset[str] = frozenset({"openai", "elevenlabs"})

# Tope de ``VOICE_MAX_SPEECH_CHARS``: el ``input`` más largo que acepta la API de
# speech de OpenAI. El schema del endpoint usa el mismo número como techo estático.
VOICE_SPEECH_CHARS_LIMIT = 4096


def validated_voice_base_url(value: str) -> str:
    """URL base de un proveedor de voz: vacía queda vacía; si no, ``validated_base_url``.

    Se valida aunque ese proveedor no esté elegido, como ``EMBEDDING_BASE_URL``: una URL
    mal escrita frena el arranque en vez de aparecer recién al elegirlo.
    """
    if not value.strip():
        return ""
    return validated_base_url(value)


def validate_voice_config(settings: Settings) -> None:
    """Fail-fast de la voz por API (ADR-029).

    - En production ningún sentido puede ser ``fake``: el cliente de prueba le
      transcribiría a un usuario real una frase fija y le respondería con audio que no
      es voz. ``off`` sí vale (la voz apagada degrada a solo texto).
    - Cada sentido que elige un proveedor, en cualquier entorno, necesita la URL base,
      la credencial y el modelo de ese proveedor; el TTS además la voz (``coral`` en
      OpenAI, el id de la voz en ElevenLabs). El STT necesita el idioma.

    El error nombra las variables que faltan, nunca un valor.
    """
    if settings.environment == "production":
        fake = [
            name
            for name, backend in (
                ("VOICE_STT_BACKEND", settings.voice_stt_backend),
                ("VOICE_TTS_BACKEND", settings.voice_tts_backend),
            )
            if backend == "fake"
        ]
        if fake:
            raise ValueError(
                f"{', '.join(fake)} no puede ser 'fake' en production: elegí un proveedor "
                "o 'off' (ADR-029)"
            )
    missing: list[str] = []
    for name in _required_for(settings):
        if name not in missing and not _present(settings, name):
            missing.append(name)
    if missing:
        raise ValueError(f"falta la configuración del proveedor de voz: {', '.join(missing)}")


# ---------- helpers internos ----------


def _required_for(settings: Settings) -> list[str]:
    """Las variables que necesita la combinación de backends elegida."""
    required: list[str] = []
    stt = settings.voice_stt_backend
    tts = settings.voice_tts_backend
    if stt == "openai":
        required += [
            "VOICE_OPENAI_BASE_URL",
            "VOICE_OPENAI_API_KEY",
            "VOICE_OPENAI_STT_MODEL",
            "VOICE_LANGUAGE",
        ]
    elif stt == "elevenlabs":
        required += [
            "VOICE_ELEVENLABS_BASE_URL",
            "VOICE_ELEVENLABS_API_KEY",
            "VOICE_ELEVENLABS_STT_MODEL",
            "VOICE_LANGUAGE",
        ]
    if tts == "openai":
        required += [
            "VOICE_OPENAI_BASE_URL",
            "VOICE_OPENAI_API_KEY",
            "VOICE_OPENAI_TTS_MODEL",
            "VOICE_OPENAI_TTS_VOICE",
        ]
    elif tts == "elevenlabs":
        required += [
            "VOICE_ELEVENLABS_BASE_URL",
            "VOICE_ELEVENLABS_API_KEY",
            "VOICE_ELEVENLABS_TTS_MODEL",
            "VOICE_ELEVENLABS_VOICE_ID",
        ]
    return required


def _present(settings: Settings, env_name: str) -> bool:
    """``True`` si la variable ``env_name`` tiene un valor (los secretos sin leerlos afuera)."""
    value = getattr(settings, env_name.lower())
    if hasattr(value, "get_secret_value"):
        return bool(value.get_secret_value())
    return bool(value)
