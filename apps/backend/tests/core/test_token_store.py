"""Tests del TokenStore: conformidad del Protocol + InMemory blocklist/contadores.

Sin Redis ni red: usan ``InMemoryTokenStore`` (determinista, con ``advance()``
para simular TTL). La conformidad del Protocol se afirma para ambas impls
(espejo del test de ``LLMClient``).
"""

from __future__ import annotations

import hashlib
import inspect
import time
from unittest.mock import AsyncMock, MagicMock

import pytest

import app.core.token_store as token_store_module
from app.core.token_store import (
    EpochCopy,
    InMemoryTokenStore,
    RedisTokenStore,
    SessionStatus,
    TokenStore,
    TokenStoreUnavailableError,
)

# asyncio_mode = "auto" (pyproject): los `async def test_*` corren sin marker.


class _BoomRedisClient:
    """Cliente Redis que explota en toda llamada: ejercita el camino fail-open.

    Espejo del ``_BoomRedisClient`` de ``tests/api/test_auth.py`` (mismo patrón).
    Cada método del ``RedisTokenStore`` debe atrapar la excepción y degradar seguro
    (reads => valor seguro, writes => best-effort), sin propagar.
    """

    async def set(self, *a: object, **k: object) -> None:
        raise RuntimeError("redis down")

    async def get(self, *a: object) -> object:
        raise RuntimeError("redis down")

    async def exists(self, *a: object) -> int:
        raise RuntimeError("redis down")

    async def mget(self, *a: object) -> list[object]:
        raise RuntimeError("redis down")

    async def eval(self, *a: object, **k: object) -> int:
        raise RuntimeError("redis down")

    async def delete(self, *a: object) -> None:
        raise RuntimeError("redis down")


# ---------- conformidad del Protocol ----------


def test_inmemory_conforms_protocol() -> None:
    assert isinstance(InMemoryTokenStore(), TokenStore)


def test_redis_store_conforms_protocol() -> None:
    # No conecta: solo verifica que la clase satisface el Protocol estructural.
    assert isinstance(RedisTokenStore(MagicMock()), TokenStore)


# ---------- blocklist ----------


async def test_revoke_then_is_revoked() -> None:
    store = InMemoryTokenStore()
    await store.revoke("jti-1", ttl_seconds=60)
    assert await store.is_revoked("jti-1") is True
    # Un jti distinto no está bloqueado.
    assert await store.is_revoked("jti-otro") is False


async def test_revoke_zero_ttl_is_noop() -> None:
    store = InMemoryTokenStore()
    await store.revoke("jti-vencido", ttl_seconds=0)
    assert await store.is_revoked("jti-vencido") is False


async def test_blocklist_expires_after_ttl() -> None:
    store = InMemoryTokenStore()
    await store.revoke("jti-1", ttl_seconds=10)
    assert await store.is_revoked("jti-1") is True
    store.advance(11)  # pasa el TTL
    assert await store.is_revoked("jti-1") is False


# ---------- revoke_if_absent (claim atómico, item 3 de #142) ----------


async def test_revoke_if_absent_inmemory_first_wins_then_loses() -> None:
    """Primera vez gana el claim (True); la segunda lo encuentra ya revocado (False)."""
    store = InMemoryTokenStore()
    assert await store.revoke_if_absent("jti-1", ttl_seconds=60) is True
    # Quedó blocklisteado.
    assert await store.is_revoked("jti-1") is True
    # Segundo intento sobre el MISMO jti: ya estaba -> pierde la carrera.
    assert await store.revoke_if_absent("jti-1", ttl_seconds=60) is False


async def test_revoke_if_absent_inmemory_zero_ttl_no_escribe() -> None:
    """ttl <= 0 (token ya expirado): True sin escribir (no se blocklistea nada)."""
    store = InMemoryTokenStore()
    assert await store.revoke_if_absent("jti-vencido", ttl_seconds=0) is True
    assert await store.is_revoked("jti-vencido") is False


async def test_revoke_if_absent_redis_first_wins_then_loses() -> None:
    """RedisTokenStore: SET NX EX -> True si lo seteó este caller, False si ya estaba."""

    class _NxRedis:
        """Modela SET NX: devuelve True solo si la key no existía."""

        def __init__(self) -> None:
            self._keys: set[str] = set()

        async def set(self, key: str, _v: str, *, nx: bool = False, ex: int = 0) -> bool | None:
            if nx and key in self._keys:
                return None  # ya existía -> NX no setea.
            self._keys.add(key)
            return True

    store = RedisTokenStore(_NxRedis())
    assert await store.revoke_if_absent("jti-1", ttl_seconds=60) is True
    # Segundo intento: la key ya existe -> NX devuelve None -> False.
    assert await store.revoke_if_absent("jti-1", ttl_seconds=60) is False


async def test_revoke_if_absent_redis_fail_open_devuelve_true() -> None:
    """fail-open: ante un Redis que explota, revoke_if_absent permite la rotación (True)."""
    store = RedisTokenStore(_BoomRedisClient())
    assert await store.revoke_if_absent("jti-1", ttl_seconds=60) is True


# ---------- familia (sid) + grace marker (item 1 de #142) ----------


async def test_revoke_family_then_is_family_revoked() -> None:
    """revoke_family(sid) bloquea esa familia; otra familia sigue libre."""
    store = InMemoryTokenStore()
    assert await store.is_family_revoked("S") is False
    await store.revoke_family("S", ttl_seconds=60)
    assert await store.is_family_revoked("S") is True
    # Otra familia (otro sid) no se ve afectada (aislamiento por sesión).
    assert await store.is_family_revoked("OTRA") is False


async def test_family_revoked_expires_after_ttl() -> None:
    """La revocación de familia self-expira al pasar el TTL."""
    store = InMemoryTokenStore()
    await store.revoke_family("S", ttl_seconds=10)
    assert await store.is_family_revoked("S") is True
    store.advance(11)
    assert await store.is_family_revoked("S") is False


async def test_grace_marker_roundtrip() -> None:
    """set_grace_marker guarda el successor; get_grace_marker lo devuelve."""
    store = InMemoryTokenStore()
    assert await store.get_grace_marker("old") is None
    await store.set_grace_marker("old", "successor-jti", ttl_seconds=30)
    assert await store.get_grace_marker("old") == "successor-jti"
    # Un jti distinto no tiene grace marker.
    assert await store.get_grace_marker("otro") is None


async def test_grace_marker_expires() -> None:
    """El grace marker self-expira al pasar la ventana."""
    store = InMemoryTokenStore()
    await store.set_grace_marker("old", "succ", ttl_seconds=30)
    assert await store.get_grace_marker("old") == "succ"
    store.advance(31)  # pasa el grace
    assert await store.get_grace_marker("old") is None


async def test_grace_marker_zero_ttl_noop() -> None:
    """ttl <= 0: no se escribe el grace marker (no-op)."""
    store = InMemoryTokenStore()
    await store.set_grace_marker("old", "succ", ttl_seconds=0)
    assert await store.get_grace_marker("old") is None


async def test_auth_status_combines_jti_and_family() -> None:
    """auth_status devuelve (jti, familia, usuario) revocados para cada combinación.

    Con ``sub=None`` el slot de usuario es siempre ``False``.
    """
    store = InMemoryTokenStore()
    # Ninguno revocado.
    assert await store.auth_status("jti-A", "sid-A", None) == (False, False, False)
    # Solo jti.
    await store.revoke("jti-A", ttl_seconds=60)
    assert await store.auth_status("jti-A", "sid-A", None) == (True, False, False)
    # jti + familia.
    await store.revoke_family("sid-A", ttl_seconds=60)
    assert await store.auth_status("jti-A", "sid-A", None) == (True, True, False)
    # Solo familia (otro jti vivo).
    assert await store.auth_status("jti-vivo", "sid-A", None) == (False, True, False)
    # Compat: ambos None -> todo False (token pre-#63 puro).
    assert await store.auth_status(None, None, None) == (False, False, False)
    # Solo jti presente (sin sid) -> family slot False.
    assert await store.auth_status("jti-A", None, None) == (True, False, False)
    # Solo sid presente (sin jti) -> jti slot False.
    assert await store.auth_status(None, "sid-A", None) == (False, True, False)


async def test_revoke_user_marca_solo_ese_sub_y_expira() -> None:
    """revoke_user(sub) prende el slot de usuario para ese sub, sin tocar jti/familia."""
    store = InMemoryTokenStore()
    assert await store.auth_status("jti-A", "sid-A", "user-A") == (False, False, False)
    await store.revoke_user("user-A", ttl_seconds=10)
    assert await store.auth_status("jti-A", "sid-A", "user-A") == (False, False, True)
    # Solo el sub (sin jti ni sid, p. ej. el refresh pasa jti=None).
    assert await store.auth_status(None, None, "user-A") == (False, False, True)
    # Otro sub no se ve afectado.
    assert await store.auth_status("jti-A", "sid-A", "user-B") == (False, False, False)
    # Sin sub, el slot se saltea aunque la marca exista.
    assert await store.auth_status("jti-A", "sid-A", None) == (False, False, False)
    # Combinado con jti + familia revocados.
    await store.revoke("jti-A", ttl_seconds=60)
    await store.revoke_family("sid-A", ttl_seconds=60)
    assert await store.auth_status("jti-A", "sid-A", "user-A") == (True, True, True)
    # La marca self-expira con su TTL.
    store.advance(11)
    assert await store.auth_status(None, None, "user-A") == (False, False, False)


async def test_revoke_user_zero_ttl_noop() -> None:
    """ttl <= 0: no se escribe la marca de usuario (no-op), como set_flag."""
    store = InMemoryTokenStore()
    await store.revoke_user("user-A", ttl_seconds=0)
    assert await store.auth_status(None, None, "user-A") == (False, False, False)


async def test_auth_status_redis_mget_single_key() -> None:
    """RedisTokenStore.auth_status mapea bien cuando solo uno de jti/sid está presente.

    MGET con una sola key devuelve una lista de longitud 1: el código no debe
    asumir un índice fijo (jti en 0, sid en 1) sino trackear qué slot es cuál.
    """

    class _MgetRedis:
        def __init__(self, revoked: set[str]) -> None:
            self._revoked = revoked

        async def mget(self, keys: list[str]) -> list[object]:
            return ["1" if k in self._revoked else None for k in keys]

    # Solo la family key está revocada; pasamos solo sid (1 key en el MGET).
    family_key = "auth:revoked_family:sid-A"
    store = RedisTokenStore(_MgetRedis({family_key}))
    assert await store.auth_status(None, "sid-A", None) == (False, True, False)
    # Solo jti presente, no revocado.
    assert await store.auth_status("jti-vivo", None, None) == (False, False, False)
    # Ambos presentes: jti vivo, familia revocada.
    assert await store.auth_status("jti-vivo", "sid-A", None) == (False, True, False)


async def test_auth_status_redis_sub_en_el_mismo_mget() -> None:
    """Con ``sub``, la key de usuario va en el MISMO MGET (1 RTT) y se mapea por slot.

    Cubre el sub solo (MGET de 1 key, como el refresh con ``jti=None`` y sin sid), el
    sub con sid (2 keys) y las tres keys juntas, sin índices fijos.
    """

    class _RecordingMgetRedis:
        def __init__(self, revoked: set[str]) -> None:
            self._revoked = revoked
            self.calls: list[list[str]] = []

        async def mget(self, keys: list[str]) -> list[object]:
            self.calls.append(list(keys))
            return ["1" if k in self._revoked else None for k in keys]

    user_key = "auth:revoked_user:user-A"
    redis = _RecordingMgetRedis({user_key})
    store = RedisTokenStore(redis)

    # Solo sub (1 key): el slot de usuario sale del índice 0.
    assert await store.auth_status(None, None, "user-A") == (False, False, True)
    # sid + sub (2 keys): el usuario está en el índice 1.
    assert await store.auth_status(None, "sid-A", "user-A") == (False, False, True)
    # Las tres keys: el usuario está en el índice 2.
    assert await store.auth_status("jti-A", "sid-A", "user-A") == (False, False, True)
    # Otro sub no revocado.
    assert await store.auth_status("jti-A", "sid-A", "user-B") == (False, False, False)
    # Un MGET por llamada, con las keys en orden jti, sid, sub.
    assert redis.calls == [
        [user_key],
        ["auth:revoked_family:sid-A", user_key],
        ["auth:blocklist:jti:jti-A", "auth:revoked_family:sid-A", user_key],
        [
            "auth:blocklist:jti:jti-A",
            "auth:revoked_family:sid-A",
            "auth:revoked_user:user-B",
        ],
    ]


async def test_auth_status_redis_sin_keys_no_llama_a_redis() -> None:
    """Sin jti, sid ni sub no hay nada que leer: ni siquiera un MGET vacío."""
    redis = MagicMock()
    store = RedisTokenStore(redis)
    assert await store.auth_status(None, None, None) == (False, False, False)
    redis.mget.assert_not_called()


async def test_auth_status_redis_fail_open() -> None:
    """fail-open: si el MGET explota, auth_status devuelve todo False (con o sin sub)."""
    store = RedisTokenStore(_BoomRedisClient())
    assert await store.auth_status("jti", "sid", None) == (False, False, False)
    assert await store.auth_status("jti", "sid", "user-A") == (False, False, False)
    assert await store.auth_status(None, None, "user-A") == (False, False, False)


async def test_revoke_user_redis_escribe_la_key_con_ttl() -> None:
    """RedisTokenStore.revoke_user hace SET de ``auth:revoked_user:<sub>`` con EX."""

    class _RecordingSetRedis:
        def __init__(self) -> None:
            self.calls: list[tuple[str, str, int]] = []

        async def set(self, key: str, value: str, *, ex: int) -> None:
            self.calls.append((key, value, ex))

    redis = _RecordingSetRedis()
    store = RedisTokenStore(redis)
    await store.revoke_user("user-A", ttl_seconds=600)
    assert redis.calls == [("auth:revoked_user:user-A", "1", 600)]


async def test_revoke_user_redis_fail_open_no_propaga() -> None:
    """Best-effort: si Redis cae, revoke_user no rompe el endpoint (no propaga)."""
    store = RedisTokenStore(_BoomRedisClient())
    await store.revoke_user("user-A", ttl_seconds=600)


async def test_grace_marker_redis_fail_open_devuelve_none() -> None:
    """fail-open: si el GET del grace explota, get_grace_marker devuelve None."""
    store = RedisTokenStore(_BoomRedisClient())
    assert await store.get_grace_marker("old") is None


async def test_grace_marker_redis_decodes_bytes() -> None:
    """get_grace_marker decodifica bytes (redis-py sin decode_responses)."""

    class _BytesRedis:
        async def get(self, _key: str) -> bytes:
            return b"successor-jti"

    store = RedisTokenStore(_BytesRedis())
    assert await store.get_grace_marker("old") == "successor-jti"


# ---------- contadores (rate-limit) ----------


async def test_incr_with_ttl_increments() -> None:
    store = InMemoryTokenStore()
    assert await store.incr_with_ttl("k", ttl_seconds=60) == 1
    assert await store.incr_with_ttl("k", ttl_seconds=60) == 2
    assert await store.incr_with_ttl("k", ttl_seconds=60) == 3


async def test_incr_ttl_set_only_on_first() -> None:
    """El TTL se fija solo en el primer incr (fixed-window): el contador expira junto."""
    store = InMemoryTokenStore()
    await store.incr_with_ttl("k", ttl_seconds=10)
    store.advance(5)
    # El segundo incr NO reinicia la ventana.
    await store.incr_with_ttl("k", ttl_seconds=10)
    store.advance(6)  # 11s desde el primer incr => ventana vencida
    assert await store.incr_with_ttl("k", ttl_seconds=10) == 1  # contador reseteado


async def test_set_has_delete_flag_roundtrip() -> None:
    store = InMemoryTokenStore()
    assert await store.has_flag("f") is False
    await store.set_flag("f", ttl_seconds=60)
    assert await store.has_flag("f") is True
    await store.delete("f")
    assert await store.has_flag("f") is False


async def test_flag_expires_after_ttl() -> None:
    store = InMemoryTokenStore()
    await store.set_flag("f", ttl_seconds=10)
    assert await store.has_flag("f") is True
    store.advance(11)
    assert await store.has_flag("f") is False


# ---------- incr_with_ttl atómico (Lua, item 4 de #142) ----------


async def test_redis_incr_with_ttl_key_nace_con_ttl() -> None:
    """Invariante: tras el primer incr la key del contador SIEMPRE tiene TTL.

    El fix (item 4) hace INCR+EXPIRE en un script Lua atómico: la key no puede
    quedar huérfana (sin TTL) ni siquiera si el proceso muere entre medio. Acá
    modelamos el contrato del script: el primer incr (c == 1) corre EXPIRE; los
    siguientes NO (fixed-window, no se reinicia la ventana).
    """

    class _LuaRedis:
        """Modela el script INCRBY+EXPIRE atómico: EXPIRE solo cuando la key nace."""

        def __init__(self) -> None:
            self.counters: dict[str, int] = {}
            self.ttls: dict[str, int] = {}

        async def eval(
            self, _script: str, _numkeys: int, key: str, ttl: int, amount: int = 1
        ) -> int:
            self.counters[key] = self.counters.get(key, 0) + int(amount)
            # La key nace cuando el contador iguala al amount cargado (mismo c == ARGV[2]
            # del Lua): solo ahí corre EXPIRE (fixed-window, no se reinicia).
            if self.counters[key] == int(amount):
                self.ttls[key] = int(ttl)
            return self.counters[key]

    redis = _LuaRedis()
    store = RedisTokenStore(redis)
    assert await store.incr_with_ttl("k", ttl_seconds=900) == 1
    # Tras el primer incr, la key nació con TTL (invariante: nunca huérfana).
    assert redis.ttls["k"] == 900
    # Segundo incr: NO reinicia el TTL (fixed-window preservado).
    assert await store.incr_with_ttl("k", ttl_seconds=900) == 2
    assert redis.ttls["k"] == 900
    # Carga de varios puntos de una (amplificación de escritura del chat): suma ``amount``
    # y NO reinicia el TTL (la key ya existía).
    assert await store.incr_with_ttl("k", ttl_seconds=900, amount=5) == 7
    assert redis.ttls["k"] == 900


async def test_redis_incr_with_ttl_fail_open_devuelve_cero() -> None:
    """fail-open: si el eval del script explota, incr_with_ttl devuelve 0 (sin freno)."""
    store = RedisTokenStore(_BoomRedisClient())
    assert await store.incr_with_ttl("k", ttl_seconds=900) == 0


# ---------- alerting del fail-open (Sentry rate-limitado, item 2 de #142) ----------


@pytest.fixture(autouse=True)
def _reset_degraded_gate() -> None:
    """Limpia el gate de rate-limit del alerting entre tests (estado de módulo)."""
    token_store_module._last_degraded_alert.clear()


async def test_fail_open_dispara_capture_message(monkeypatch: pytest.MonkeyPatch) -> None:
    """El camino boom emite un sentry_sdk.capture_message (alerting del fail-open)."""
    calls: list[tuple[str, str]] = []

    def _fake_capture(message: str, *, level: str = "info", **_k: object) -> None:
        calls.append((message, level))

    monkeypatch.setattr(token_store_module.sentry_sdk, "capture_message", _fake_capture)

    store = RedisTokenStore(_BoomRedisClient())
    secret_key = "auth:blocklist:jti:SECRET-JTI-MARKER"
    assert await store.has_flag(secret_key) is False  # fail-open, no rompe.
    assert len(calls) == 1
    message, level = calls[0]
    assert level == "warning"
    assert "has_flag" in message
    # Regla #4: solo op + type(exc).__name__, nunca jti/key/DSN/str(exc).
    assert "RuntimeError" in message
    assert "redis down" not in message
    assert "SECRET-JTI-MARKER" not in message


async def test_fail_open_alert_rate_limitado(monkeypatch: pytest.MonkeyPatch) -> None:
    """Dos fallos seguidos de la MISMA op dentro de la ventana -> un solo capture_message."""
    calls: list[str] = []

    def _fake_capture(message: str, *, level: str = "info", **_k: object) -> None:
        calls.append(message)

    monkeypatch.setattr(token_store_module.sentry_sdk, "capture_message", _fake_capture)

    store = RedisTokenStore(_BoomRedisClient())
    # Dos reads consecutivas de la misma op: el gate rate-limita el segundo alert.
    assert await store.has_flag("a") is False
    assert await store.has_flag("b") is False
    assert len(calls) == 1  # el segundo cae dentro de la ventana de ~60s.


async def test_fail_open_alert_por_op_independiente(monkeypatch: pytest.MonkeyPatch) -> None:
    """El rate-limit es POR nombre de op: ops distintas disparan alerts distintos."""
    ops: list[str] = []

    def _fake_capture(message: str, *, level: str = "info", **_k: object) -> None:
        ops.append(message)

    monkeypatch.setattr(token_store_module.sentry_sdk, "capture_message", _fake_capture)

    store = RedisTokenStore(_BoomRedisClient())
    assert await store.has_flag("x") is False  # op has_flag
    await store.delete("y")  # op delete (distinta)
    # Dos ops distintas -> dos alerts (el gate es per-op).
    assert len(ops) == 2
    assert any("has_flag" in m for m in ops)
    assert any("delete" in m for m in ops)


async def test_fail_closed_avisa_como_fail_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    """Las ops que cortan el pedido no se reportan como un fail-open."""
    calls: list[str] = []

    def _fake_capture(message: str, *, level: str = "info", **_k: object) -> None:
        calls.append(message)

    monkeypatch.setattr(token_store_module.sentry_sdk, "capture_message", _fake_capture)

    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await store.claim_google_token("jti", ttl_seconds=60)
    with pytest.raises(TokenStoreUnavailableError):
        await store.raise_user_epoch("sub", 1, ttl_seconds=60)

    assert len(calls) == 2
    assert all("(fail-closed)" in m for m in calls)


@pytest.mark.parametrize("cls", [TokenStore, RedisTokenStore, InMemoryTokenStore])
def test_auth_status_exige_sub_sin_default(cls: type) -> None:
    """``sub`` es obligatorio (sin default) en el Protocol y en las dos impls.

    Un caller nuevo no puede olvidarse del chequeo de usuario por omisión: tiene que
    pasar el ``sub`` o un ``None`` explícito.
    """
    params = inspect.signature(cls.auth_status).parameters
    assert list(params) == ["self", "jti", "sid", "sub"]
    assert all(p.default is inspect.Parameter.empty for p in params.values())


# ---------- época de sesión (ADR-032 D5) ----------


async def test_session_status_inmemory_trae_la_epoca() -> None:
    """``session_status`` suma la copia de la época del ``sub`` a las tres revocaciones."""
    store = InMemoryTokenStore()
    assert await store.session_status("jti-A", "sid-A", "user-A") == SessionStatus(
        False, False, False, None
    )
    await store.raise_user_epoch("user-A", 2, ttl_seconds=60)
    await store.revoke_family("sid-A", ttl_seconds=60)
    assert await store.session_status("jti-A", "sid-A", "user-A") == SessionStatus(
        False, True, False, 2
    )
    # Otro sub no ve la época de user-A; sin sub no hay época que leer.
    assert (await store.session_status(None, None, "user-B")).user_epoch is None
    assert (await store.session_status("jti-A", None, None)).user_epoch is None


async def test_raise_user_epoch_inmemory_solo_sube_y_expira() -> None:
    """La copia no baja (una época vieja tardía no la pisa) y vence con su TTL."""
    store = InMemoryTokenStore()
    await store.raise_user_epoch("user-A", 3, ttl_seconds=10)
    await store.raise_user_epoch("user-A", 2, ttl_seconds=10)
    assert (await store.session_status(None, None, "user-A")).user_epoch == 3
    await store.raise_user_epoch("user-A", 4, ttl_seconds=10)
    assert (await store.session_status(None, None, "user-A")).user_epoch == 4
    store.advance(11)
    assert (await store.session_status(None, None, "user-A")).user_epoch is None


async def test_raise_user_epoch_inmemory_igual_renueva_el_ttl() -> None:
    """La misma época reescribe la copia: un corte repetido cubre desde el segundo."""
    store = InMemoryTokenStore()
    await store.raise_user_epoch("user-A", 3, ttl_seconds=10)
    store.advance(8)
    await store.raise_user_epoch("user-A", 3, ttl_seconds=10)
    store.advance(8)
    assert (await store.session_status(None, None, "user-A")).user_epoch == 3


async def test_raise_user_epoch_ttl_no_positivo_levanta() -> None:
    """Sin TTL no se escribe nada, y eso dejaría vivos los access viejos: ``ValueError``."""
    store = InMemoryTokenStore()
    with pytest.raises(ValueError, match="ttl_seconds"):
        await store.raise_user_epoch("user-A", 1, ttl_seconds=0)


async def test_raise_user_epoch_redis_ttl_no_positivo_levanta() -> None:
    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(ValueError, match="ttl_seconds"):
        await store.raise_user_epoch("user-A", 1, ttl_seconds=-1)


async def test_restore_user_epoch_inmemory_repone_la_anterior_con_su_vida() -> None:
    """La compensación deja lo que había, y no toca la copia de un corte posterior."""
    store = InMemoryTokenStore()

    async def copy() -> int | None:
        return (await store.session_status(None, None, "user-A")).user_epoch

    assert await store.raise_user_epoch("user-A", 3, ttl_seconds=60) is None
    store.advance(20)
    previous = await store.raise_user_epoch("user-A", 4, ttl_seconds=600)
    assert previous is not None
    assert previous.epoch == 3
    assert 39_000 < previous.ttl_ms <= 40_000

    await store.restore_user_epoch("user-A", 5, previous)
    assert await copy() == 4
    await store.restore_user_epoch("user-A", 4, previous)
    assert await copy() == 3
    store.advance(41)
    assert await copy() is None

    # Si no había ninguna, no queda ninguna.
    await store.restore_user_epoch(
        "user-A", 5, await store.raise_user_epoch("user-A", 5, ttl_seconds=60)
    )
    assert await copy() is None


async def test_restore_user_epoch_redis_usa_el_lua_y_falla_abierto() -> None:
    redis = MagicMock()
    calls: list[tuple[object, ...]] = []

    async def _eval(*args: object) -> int:
        calls.append(args)
        return 1

    redis.eval = _eval
    await RedisTokenStore(redis).restore_user_epoch("user-A", 4, EpochCopy(3, 9_000))
    await RedisTokenStore(redis).restore_user_epoch("user-A", 4, None)
    script, key = token_store_module._RESTORE_EPOCH_LUA, "auth:user_epoch:user-A"
    assert calls == [(script, 1, key, 4, 3, 9_000), (script, 1, key, 4, 0, 0)]
    # Sin Redis no propaga: la copia vence sola con su TTL.
    await RedisTokenStore(_BoomRedisClient()).restore_user_epoch("user-A", 4, None)


async def test_session_status_redis_epoca_en_el_mismo_mget() -> None:
    """Con ``sub``, la key de la época va en el MISMO MGET, después de la de usuario."""

    class _RecordingMgetRedis:
        def __init__(self, values: dict[str, object]) -> None:
            self._values = values
            self.calls: list[list[str]] = []

        async def mget(self, keys: list[str]) -> list[object]:
            self.calls.append(list(keys))
            return [self._values.get(k) for k in keys]

    redis = _RecordingMgetRedis({"auth:user_epoch:user-A": b"5"})
    store = RedisTokenStore(redis)
    assert await store.session_status("jti-A", "sid-A", "user-A") == SessionStatus(
        False, False, False, 5
    )
    assert await store.session_status(None, None, "user-B") == SessionStatus(
        False, False, False, None
    )
    assert redis.calls == [
        [
            "auth:blocklist:jti:jti-A",
            "auth:revoked_family:sid-A",
            "auth:revoked_user:user-A",
            "auth:user_epoch:user-A",
        ],
        ["auth:revoked_user:user-B", "auth:user_epoch:user-B"],
    ]
    # auth_status no lee la época: sigue con sus tres keys.
    assert await store.auth_status(None, None, "user-A") == (False, False, False)
    assert redis.calls[-1] == ["auth:revoked_user:user-A"]


async def test_session_status_redis_epoca_basura_es_none() -> None:
    """Un valor que no es un entero en la key de la época no corta nada."""

    class _MgetRedis:
        def __init__(self, value: object) -> None:
            self._value = value

        async def mget(self, keys: list[str]) -> list[object]:
            return [self._value if k.startswith("auth:user_epoch:") else None for k in keys]

    for basura in (b"no-es-un-numero", bytes([0xFF, 0xFE])):
        store = RedisTokenStore(_MgetRedis(basura))
        assert (await store.session_status(None, None, "user-A")).user_epoch is None


async def test_session_status_redis_fail_open() -> None:
    """fail-open: si el MGET explota, nada revocado y sin época."""
    store = RedisTokenStore(_BoomRedisClient())
    assert await store.session_status("jti", "sid", "user-A") == SessionStatus(
        False, False, False, None
    )


async def test_raise_user_epoch_redis_usa_el_lua_con_ttl() -> None:
    """La subida va en un solo EVAL (solo si es mayor) con la época y el TTL."""
    redis = MagicMock()
    calls: list[tuple[object, ...]] = []

    results = iter([[5, 40_000], [-1, -2]])

    async def _eval(*args: object) -> list[int]:
        calls.append(args)
        return next(results)

    redis.eval = _eval
    store = RedisTokenStore(redis)
    # Devuelve lo que había; -1 es que no había nada.
    assert await store.raise_user_epoch("user-A", 7, ttl_seconds=90) == EpochCopy(5, 40_000)
    assert await store.raise_user_epoch("user-A", 7, ttl_seconds=90) is None
    script, numkeys, key, epoch, ttl = calls[0]
    assert script == token_store_module._RAISE_EPOCH_LUA
    assert (numkeys, key, epoch, ttl) == (1, "auth:user_epoch:user-A", 7, 90)


async def test_raise_user_epoch_redis_falla_cerrado() -> None:
    """Si Redis no responde, levanta ``TokenStoreUnavailableError`` (no se traga)."""
    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await store.raise_user_epoch("user-A", 1, ttl_seconds=60)


# ---------- Uso único del ID token de Google (ADR-032 D1) ----------


async def test_claim_google_token_inmemory_una_sola_vez_y_expira() -> None:
    store = InMemoryTokenStore()
    assert await store.claim_google_token("jti-g", ttl_seconds=10) is True
    assert await store.claim_google_token("jti-g", ttl_seconds=10) is False
    assert await store.claim_google_token("otro-jti", ttl_seconds=10) is True
    store.advance(11)
    assert await store.claim_google_token("jti-g", ttl_seconds=10) is True


async def test_claim_google_token_ttl_no_positivo_levanta() -> None:
    for store in (InMemoryTokenStore(), RedisTokenStore(MagicMock())):
        with pytest.raises(ValueError, match="ttl_seconds"):
            await store.claim_google_token("jti-g", ttl_seconds=0)


async def test_claim_google_token_redis_set_nx_con_el_hash_del_jti() -> None:
    """``SET NX EX`` sobre el SHA-256 del ``jti``: el jti crudo no va en la key."""
    redis = MagicMock()
    calls: list[tuple[tuple[object, ...], dict[str, object]]] = []
    results = iter([True, None])

    async def _set(*args: object, **kwargs: object) -> object:
        calls.append((args, kwargs))
        return next(results)

    redis.set = _set
    store = RedisTokenStore(redis)
    assert await store.claim_google_token("jti-g", ttl_seconds=90) is True
    assert await store.claim_google_token("jti-g", ttl_seconds=90) is False
    (key, value), kwargs = calls[0]
    assert key == "auth:google_jti:" + hashlib.sha256(b"jti-g").hexdigest()
    assert "jti-g" not in str(key)
    assert value == "1"
    assert kwargs == {"nx": True, "ex": 90}


async def test_claim_google_token_redis_falla_cerrado() -> None:
    """Si Redis no responde, levanta: un token que no se puede marcar no se acepta."""
    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await store.claim_google_token("jti-g", ttl_seconds=60)


# ---------- Desafío del borrado de cuenta con Google (ADR-032 D6) ----------


async def test_delete_challenge_inmemory_sirve_una_sola_vez() -> None:
    store = InMemoryTokenStore()
    await store.put_delete_challenge("user-A", "nonce-1", ttl_seconds=300)
    # Otro nonce, u otro usuario, no lo consumen ni lo borran.
    assert await store.consume_delete_challenge("user-A", "nonce-x") is False
    assert await store.consume_delete_challenge("user-B", "nonce-1") is False
    assert await store.consume_delete_challenge("user-A", "nonce-1") is True
    assert await store.consume_delete_challenge("user-A", "nonce-1") is False


async def test_delete_challenge_inmemory_el_nuevo_reemplaza_al_viejo() -> None:
    store = InMemoryTokenStore()
    await store.put_delete_challenge("user-A", "viejo", ttl_seconds=300)
    await store.put_delete_challenge("user-A", "nuevo", ttl_seconds=300)
    # El viejo ya no sirve, y probarlo no borra el vigente.
    assert await store.consume_delete_challenge("user-A", "viejo") is False
    assert await store.consume_delete_challenge("user-A", "nuevo") is True


async def test_delete_challenge_inmemory_vale_hasta_que_vence() -> None:
    store = InMemoryTokenStore()
    await store.put_delete_challenge("user-A", "antes", ttl_seconds=300)
    store.advance(299)
    assert await store.consume_delete_challenge("user-A", "antes") is True

    await store.put_delete_challenge("user-A", "despues", ttl_seconds=300)
    store.advance(301)
    assert await store.consume_delete_challenge("user-A", "despues") is False


async def test_delete_challenge_ttl_no_positivo_levanta() -> None:
    for store in (InMemoryTokenStore(), RedisTokenStore(MagicMock())):
        with pytest.raises(ValueError, match="ttl_seconds"):
            await store.put_delete_challenge("user-A", "nonce", ttl_seconds=0)


async def test_delete_challenge_redis_guarda_el_hash_y_consume_con_el_lua() -> None:
    redis = MagicMock()
    sets: list[tuple[tuple[object, ...], dict[str, object]]] = []
    evals: list[tuple[object, ...]] = []
    results = iter([1, 0])

    async def _set(*args: object, **kwargs: object) -> bool:
        sets.append((args, kwargs))
        return True

    async def _eval(*args: object) -> int:
        evals.append(args)
        return next(results)

    redis.set = _set
    redis.eval = _eval
    store = RedisTokenStore(redis)
    await store.put_delete_challenge("user-A", "nonce-1", ttl_seconds=300)
    assert await store.consume_delete_challenge("user-A", "nonce-1") is True
    assert await store.consume_delete_challenge("user-A", "nonce-1") is False

    digest = hashlib.sha256(b"nonce-1").hexdigest()
    assert sets == [(("users:delete_challenge:user-A", digest), {"ex": 300})]
    assert evals[0] == (
        token_store_module._DEL_IF_EQUALS_LUA,
        1,
        "users:delete_challenge:user-A",
        digest,
    )


async def test_delete_challenge_redis_falla_cerrado(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        token_store_module.sentry_sdk,
        "capture_message",
        lambda message, **_k: calls.append(message),
    )
    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await store.put_delete_challenge("user-A", "nonce", ttl_seconds=300)
    with pytest.raises(TokenStoreUnavailableError):
        await store.consume_delete_challenge("user-A", "nonce")
    assert len(calls) == 2
    assert all("(fail-closed)" in m for m in calls)


# ---------- Código de recuperación de la contraseña (ADR-034 D3) ----------


async def test_reset_code_inmemory_sirve_una_sola_vez_y_solo_a_su_usuario() -> None:
    store = InMemoryTokenStore()
    await store.put_password_reset_code("user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1)
    assert await store.consume_password_reset_code("user-B", "ABCD2345", max_attempts=5) is False
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is True
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is False


async def test_reset_code_inmemory_se_borra_al_quinto_intento_errado() -> None:
    store = InMemoryTokenStore()
    await store.put_password_reset_code("user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1)
    for _ in range(4):
        assert not await store.consume_password_reset_code("user-A", "ZZZZ9999", max_attempts=5)
    # Cuatro errados no lo queman: el correcto todavía sirve.
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is True

    await store.put_password_reset_code("user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1)
    for _ in range(5):
        assert not await store.consume_password_reset_code("user-A", "ZZZZ9999", max_attempts=5)
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is False


async def test_reset_code_inmemory_el_nuevo_reemplaza_y_reinicia_los_intentos() -> None:
    store = InMemoryTokenStore()
    await store.put_password_reset_code("user-A", "VIEJO234", ttl_seconds=1800, requested_at_ms=1)
    for _ in range(4):
        await store.consume_password_reset_code("user-A", "ZZZZ9999", max_attempts=5)
    await store.put_password_reset_code("user-A", "NUEVO234", ttl_seconds=1800, requested_at_ms=1)
    assert await store.consume_password_reset_code("user-A", "VIEJO234", max_attempts=5) is False
    # Con el viejo eran 4 errados; el nuevo arrancó de cero y aguanta este quinto.
    assert await store.consume_password_reset_code("user-A", "NUEVO234", max_attempts=5) is True


async def test_reset_code_inmemory_vence_y_se_puede_borrar() -> None:
    store = InMemoryTokenStore()
    await store.put_password_reset_code("user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1)
    store.advance(1801)
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is False

    await store.put_password_reset_code("user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1)
    await store.drop_password_reset_code("user-A")
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is False


async def test_reset_code_inmemory_descarta_el_que_se_pidio_antes_del_corte() -> None:
    store = InMemoryTokenStore()
    before = int(time.time() * 1000)
    await store.drop_password_reset_code("user-A")

    async def put(requested_at_ms: int, user: str = "user-A") -> bool:
        return await store.put_password_reset_code(
            user, "ABCD2345", ttl_seconds=1800, requested_at_ms=requested_at_ms
        )

    assert await put(before) is False
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is False
    # Uno pedido después sirve, y el corte de una cuenta no toca a otra.
    assert await put(before + 60_000) is True
    assert await put(before, "user-B") is True


async def test_reset_code_ttl_no_positivo_levanta() -> None:
    for store in (InMemoryTokenStore(), RedisTokenStore(MagicMock())):
        with pytest.raises(ValueError, match="ttl_seconds"):
            await store.put_password_reset_code(
                "user-A", "ABCD2345", ttl_seconds=0, requested_at_ms=1
            )


async def test_reset_code_redis_guarda_solo_el_hash_y_usa_los_lua() -> None:
    redis = MagicMock()
    evals: list[tuple[object, ...]] = []
    results = iter([1, 1, 0, 1, 0])

    async def _eval(*args: object) -> int:
        evals.append(args)
        return next(results)

    async def put() -> bool:
        return await store.put_password_reset_code(
            "user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1
        )

    redis.eval = _eval
    store = RedisTokenStore(redis)
    assert await put() is True
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is True
    assert await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5) is False
    await store.drop_password_reset_code("user-A")
    # El script dijo que se pidió antes del corte.
    assert await put() is False

    digest = hashlib.sha256(b"ABCD2345").hexdigest()
    key = "auth:password_reset:user-A"
    cut = "auth:password_reset_cut:user-A"
    assert evals[0] == (token_store_module._PUT_RESET_CODE_LUA, 2, key, cut, digest, 1800, 1)
    assert evals[1] == (token_store_module._CONSUME_RESET_CODE_LUA, 1, key, digest, 5)
    script, *keys, now_ms, ttl = evals[3]
    assert (script, keys, ttl) == (token_store_module._CUT_RESET_CODES_LUA, [2, key, cut], 3600)
    assert abs(int(str(now_ms)) - time.time() * 1000) < 60_000
    # El código en claro no viaja a Redis.
    assert all("ABCD2345" not in str(arg) for call in evals for arg in call[2:])


async def test_reset_code_redis_falla_cerrado() -> None:
    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await store.put_password_reset_code(
            "user-A", "ABCD2345", ttl_seconds=1800, requested_at_ms=1
        )
    with pytest.raises(TokenStoreUnavailableError):
        await store.consume_password_reset_code("user-A", "ABCD2345", max_attempts=5)
    with pytest.raises(TokenStoreUnavailableError):
        await store.drop_password_reset_code("user-A")


# ---------- Marca de una sola vez de los avisos (ADR-042) ----------


async def test_claim_flag_inmemory_una_sola_vez_y_expira() -> None:
    store = InMemoryTokenStore()
    assert await store.claim_flag("push:daily:u:2026-12-16", ttl_seconds=10) is True
    assert await store.claim_flag("push:daily:u:2026-12-16", ttl_seconds=10) is False
    assert await store.has_flag("push:daily:u:2026-12-16") is True
    store.advance(11)
    assert await store.claim_flag("push:daily:u:2026-12-16", ttl_seconds=10) is True


async def test_claim_flag_redis_es_set_nx_ex() -> None:
    redis = MagicMock()
    calls: list[tuple[tuple[object, ...], dict[str, object]]] = []
    results = iter([True, None])

    async def _set(*args: object, **kwargs: object) -> object:
        calls.append((args, kwargs))
        return next(results)

    redis.set = _set
    store = RedisTokenStore(redis)
    assert await store.claim_flag("push:event:x", ttl_seconds=60) is True
    assert await store.claim_flag("push:event:x", ttl_seconds=60) is False
    assert calls[0] == (("push:event:x", "1"), {"nx": True, "ex": 60})


async def test_claim_flag_falla_cerrado_sin_redis() -> None:
    store = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await store.claim_flag("push:event:x", ttl_seconds=60)


# ---------- Desafío para crear la contraseña de una cuenta de Google ----------


async def test_password_challenge_no_se_mezcla_con_el_del_borrado() -> None:
    store = InMemoryTokenStore()
    await store.put_password_challenge("user-A", "nonce-1", ttl_seconds=300)
    assert await store.consume_delete_challenge("user-A", "nonce-1") is False
    assert await store.consume_password_challenge("user-A", "nonce-1") is True
    assert await store.consume_password_challenge("user-A", "nonce-1") is False


async def test_password_challenge_redis_usa_su_key_y_falla_cerrado() -> None:
    redis = MagicMock()
    redis.set = AsyncMock(return_value=True)
    redis.eval = AsyncMock(return_value=1)
    store = RedisTokenStore(redis)
    await store.put_password_challenge("user-A", "nonce-1", ttl_seconds=300)
    assert await store.consume_password_challenge("user-A", "nonce-1") is True

    digest = hashlib.sha256(b"nonce-1").hexdigest()
    redis.set.assert_awaited_once_with("auth:password_challenge:user-A", digest, ex=300)
    redis.eval.assert_awaited_once_with(
        token_store_module._DEL_IF_EQUALS_LUA, 1, "auth:password_challenge:user-A", digest
    )

    down = RedisTokenStore(_BoomRedisClient())
    with pytest.raises(TokenStoreUnavailableError):
        await down.put_password_challenge("user-A", "nonce", ttl_seconds=300)
    with pytest.raises(TokenStoreUnavailableError):
        await down.consume_password_challenge("user-A", "nonce")
