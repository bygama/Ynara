"""Tests de la config de voz por API (``VOICE_*``, ADR-029): defaults y fail-fast.

``Settings`` declara los campos y ``app/core/voice_providers.py`` valida: cada sentido
que elige un proveedor necesita su URL, credencial, modelo (y voz); en production
ningún sentido puede ser ``fake`` (``off`` sí). Los errores nombran variables, nunca
valores.
"""

from __future__ import annotations

import json

import pytest

from app.core.config import Settings
from app.core.ratelimit import check_voice_stt_rate_limit, check_voice_tts_rate_limit
from app.core.token_store import InMemoryTokenStore

_OPENAI_KEY = "sk-test-voz-openai-secreta-0123"
_ELEVEN_KEY = "xi-test-voz-eleven-secreta-0123"


def _settings(**overrides: object) -> Settings:
    kwargs: dict[str, object] = {
        "_env_file": None,
        "DATABASE_URL": "postgresql://test:test@localhost/test",
        "REDIS_URL": "redis://localhost:6379/0",
        "JWT_SECRET": "x" * 40,
    }
    kwargs.update(overrides)
    return Settings(**kwargs)  # type: ignore[arg-type]


# Production lista salvo la voz: inferencia y embeddings por API, CORS y master key.
_PROD: dict[str, object] = {
    "environment": "production",
    "MEMORY_ENCRYPTION_MASTER_KEY": "k" * 44,
    "cors_origins": ["https://app.ynara.com"],
    "LLM_BACKEND": "api",
    "LLM_PROVIDERS": json.dumps(
        [
            {
                "name": "principal",
                "base_url": "https://api.proveedor.test/v1",
                "models": {"conversacional": "org/chat", "agente": "org/agent"},
            }
        ]
    ),
    "llm_api_keys": {"principal": "sk-test-principal"},
    "EMBEDDING_BACKEND": "api",
    "EMBEDDING_BASE_URL": "https://api.embeddings.test/v1",
    "EMBEDDING_API_KEY": "sk-test-embeddings",
}


def test_defaults() -> None:
    s = _settings()

    assert s.voice_stt_backend == "fake"
    assert s.voice_tts_backend == "fake"
    assert s.voice_openai_base_url == "https://api.openai.com/v1"
    assert s.voice_openai_stt_model == "gpt-4o-mini-transcribe"
    assert s.voice_openai_tts_model == "gpt-4o-mini-tts"
    assert s.voice_openai_tts_voice == "coral"
    assert "rioplatense" in s.voice_openai_tts_instructions
    assert s.voice_elevenlabs_base_url == "https://api.elevenlabs.io/v1"
    assert s.voice_elevenlabs_stt_model == "scribe_v2"
    assert s.voice_elevenlabs_tts_model == "eleven_multilingual_v2"
    assert s.voice_elevenlabs_voice_id == ""
    assert s.voice_language == "es"
    assert s.voice_max_audio_bytes == 10 * 1024 * 1024
    assert s.voice_max_speech_chars == 2000
    assert s.voice_timeout_s == 30.0
    assert s.voice_daily_audio_seconds == 1800
    assert s.voice_daily_speech_chars == 20000
    assert s.voice_request_deadline_s == 60.0
    assert s.voice_openai_api_key.get_secret_value() == ""


def test_openai_for_both_directions_starts() -> None:
    s = _settings(
        VOICE_STT_BACKEND="openai",
        VOICE_TTS_BACKEND="openai",
        VOICE_OPENAI_API_KEY=f"  {_OPENAI_KEY}  ",
        VOICE_OPENAI_STT_MODEL=" gpt-4o-transcribe ",
    )

    assert s.voice_openai_api_key.get_secret_value() == _OPENAI_KEY
    assert s.voice_openai_stt_model == "gpt-4o-transcribe"


def test_openai_stt_with_elevenlabs_tts_starts() -> None:
    s = _settings(
        VOICE_STT_BACKEND="openai",
        VOICE_TTS_BACKEND="elevenlabs",
        VOICE_OPENAI_API_KEY=_OPENAI_KEY,
        VOICE_ELEVENLABS_API_KEY=_ELEVEN_KEY,
        VOICE_ELEVENLABS_VOICE_ID="voz123",
    )

    assert s.voice_stt_backend == "openai"
    assert s.voice_tts_backend == "elevenlabs"


@pytest.mark.parametrize(
    ("overrides", "missing"),
    [
        ({"VOICE_STT_BACKEND": "openai"}, "VOICE_OPENAI_API_KEY"),
        ({"VOICE_TTS_BACKEND": "openai", "VOICE_OPENAI_API_KEY": "   "}, "VOICE_OPENAI_API_KEY"),
        ({"VOICE_STT_BACKEND": "elevenlabs"}, "VOICE_ELEVENLABS_API_KEY"),
        (
            {"VOICE_TTS_BACKEND": "elevenlabs", "VOICE_ELEVENLABS_API_KEY": _ELEVEN_KEY},
            "VOICE_ELEVENLABS_VOICE_ID",
        ),
        (
            {
                "VOICE_STT_BACKEND": "openai",
                "VOICE_OPENAI_API_KEY": _OPENAI_KEY,
                "VOICE_OPENAI_STT_MODEL": "  ",
            },
            "VOICE_OPENAI_STT_MODEL",
        ),
        (
            {
                "VOICE_TTS_BACKEND": "openai",
                "VOICE_OPENAI_API_KEY": _OPENAI_KEY,
                "VOICE_OPENAI_TTS_VOICE": "",
            },
            "VOICE_OPENAI_TTS_VOICE",
        ),
        (
            {
                "VOICE_STT_BACKEND": "elevenlabs",
                "VOICE_ELEVENLABS_API_KEY": _ELEVEN_KEY,
                "VOICE_LANGUAGE": " ",
            },
            "VOICE_LANGUAGE",
        ),
        (
            {
                "VOICE_STT_BACKEND": "openai",
                "VOICE_OPENAI_API_KEY": _OPENAI_KEY,
                "VOICE_OPENAI_BASE_URL": "",
            },
            "VOICE_OPENAI_BASE_URL",
        ),
    ],
    ids=[
        "openai-sin-clave",
        "openai-clave-en-blanco",
        "elevenlabs-sin-clave",
        "elevenlabs-tts-sin-voz",
        "openai-sin-modelo-stt",
        "openai-sin-voz",
        "sin-idioma",
        "openai-sin-url",
    ],
)
def test_provider_without_its_config_does_not_start(
    overrides: dict[str, object], missing: str
) -> None:
    with pytest.raises(ValueError, match="falta la configuración del proveedor de voz") as exc:
        _settings(**overrides)

    assert missing in str(exc.value)
    assert _OPENAI_KEY not in str(exc.value)
    assert _ELEVEN_KEY not in str(exc.value)


def test_elevenlabs_stt_does_not_need_a_voice_id() -> None:
    s = _settings(VOICE_STT_BACKEND="elevenlabs", VOICE_ELEVENLABS_API_KEY=_ELEVEN_KEY)

    assert s.voice_stt_backend == "elevenlabs"


def test_missing_variables_are_listed_once() -> None:
    with pytest.raises(ValueError) as exc:
        _settings(VOICE_STT_BACKEND="openai", VOICE_TTS_BACKEND="openai")

    assert str(exc.value).count("VOICE_OPENAI_API_KEY") == 1


def test_invalid_base_url_does_not_start_even_if_unused() -> None:
    with pytest.raises(ValueError, match="https"):
        _settings(VOICE_ELEVENLABS_BASE_URL="http://voz.proveedor.test/v1")


def test_base_url_is_normalized() -> None:
    s = _settings(VOICE_OPENAI_BASE_URL=" https://voz.proveedor.test/v1/ ")

    assert s.voice_openai_base_url == "https://voz.proveedor.test/v1"


@pytest.mark.parametrize("backend", ["sí", "OPENAI", "api", ""])
def test_unknown_backend_does_not_start(backend: str) -> None:
    with pytest.raises(ValueError):
        _settings(VOICE_TTS_BACKEND=backend)


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("VOICE_MAX_SPEECH_CHARS", 4097),
        ("VOICE_MAX_SPEECH_CHARS", 0),
        ("VOICE_MAX_AUDIO_BYTES", 0),
        ("VOICE_TIMEOUT_S", 0),
        ("VOICE_DAILY_AUDIO_SECONDS", 0),
        ("VOICE_DAILY_SPEECH_CHARS", 0),
        ("VOICE_REQUEST_DEADLINE_S", 0),
    ],
)
def test_limits_are_bounded(name: str, value: int) -> None:
    with pytest.raises(ValueError):
        _settings(**{name: value})


def test_speech_chars_accepts_the_api_maximum() -> None:
    assert _settings(VOICE_MAX_SPEECH_CHARS=4096).voice_max_speech_chars == 4096


# ---------- production ----------


@pytest.mark.parametrize(
    ("overrides", "named"),
    [
        ({"VOICE_TTS_BACKEND": "off"}, "VOICE_STT_BACKEND"),
        ({"VOICE_STT_BACKEND": "off"}, "VOICE_TTS_BACKEND"),
        ({}, "VOICE_STT_BACKEND, VOICE_TTS_BACKEND"),
    ],
    ids=["stt-fake", "tts-fake", "default-fake"],
)
def test_prod_with_fake_voice_does_not_start(overrides: dict[str, object], named: str) -> None:
    with pytest.raises(ValueError, match="no puede ser 'fake' en production") as exc:
        _settings(**_PROD, **overrides)

    assert named in str(exc.value)


def test_prod_with_voice_off_starts() -> None:
    s = _settings(**_PROD, VOICE_STT_BACKEND="off", VOICE_TTS_BACKEND="off")

    assert s.voice_stt_backend == "off"


def test_prod_with_real_providers_starts() -> None:
    s = _settings(
        **_PROD,
        VOICE_STT_BACKEND="openai",
        VOICE_TTS_BACKEND="elevenlabs",
        VOICE_OPENAI_API_KEY=_OPENAI_KEY,
        VOICE_ELEVENLABS_API_KEY=_ELEVEN_KEY,
        VOICE_ELEVENLABS_VOICE_ID="voz123",
    )

    assert s.environment == "production"


def test_prod_config_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Como en el arranque real: los ``VOICE_*`` por variables de entorno."""
    monkeypatch.setenv("VOICE_STT_BACKEND", "elevenlabs")
    monkeypatch.setenv("VOICE_TTS_BACKEND", "off")
    monkeypatch.setenv("VOICE_ELEVENLABS_API_KEY", f" {_ELEVEN_KEY} ")

    s = _settings(**_PROD)

    assert s.voice_stt_backend == "elevenlabs"
    assert s.voice_elevenlabs_api_key.get_secret_value() == _ELEVEN_KEY


def test_validation_error_does_not_echo_the_keys() -> None:
    """``hide_input_in_errors``: un error de otro campo no repite las credenciales."""
    with pytest.raises(ValueError) as exc:
        _settings(
            VOICE_STT_BACKEND="nada",
            VOICE_OPENAI_API_KEY=_OPENAI_KEY,
            VOICE_ELEVENLABS_API_KEY=_ELEVEN_KEY,
        )

    assert _OPENAI_KEY not in str(exc.value)
    assert _ELEVEN_KEY not in str(exc.value)


# ---------- rate-limit ----------


@pytest.mark.parametrize(
    ("check", "max_name", "prefix"),
    [
        (check_voice_stt_rate_limit, "voice_stt_max_requests", "voice:ratelimit:stt:"),
        (check_voice_tts_rate_limit, "voice_tts_max_requests", "voice:ratelimit:tts:"),
    ],
    ids=["stt", "tts"],
)
async def test_voice_rate_limit_per_user_and_direction(
    check: object, max_name: str, prefix: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(**{max_name.upper(): 2})
    monkeypatch.setattr("app.core.ratelimit.get_settings", lambda: settings)
    store = InMemoryTokenStore()
    assert callable(check)

    assert await check(store, user_id="u1")
    assert await check(store, user_id="u1")
    assert not await check(store, user_id="u1")
    # Otro usuario tiene su propio bucket.
    assert await check(store, user_id="u2")
    assert any(key.startswith(f"{prefix}u1") for key in vars(store)["_counters"])
