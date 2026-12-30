"""La época de sesión y los códigos de recuperación en las dos implementaciones del store.

Con ``InMemoryTokenStore`` corren siempre; con Redis (``integration``, ``TEST_REDIS_URL``)
prueban los scripts Lua, que ningún otro test ejecuta. El mismo cuerpo para las dos: si una se
aparta de la otra, falla.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass

import pytest
import pytest_asyncio
import redis.asyncio as aioredis

import app.core.token_store as token_store_module
from app.core.token_store import (
    PASSWORD_RESET_CUT_TTL_SECONDS,
    EpochCopy,
    InMemoryTokenStore,
    RedisTokenStore,
    TokenStore,
)


@dataclass
class _Case:
    store: TokenStore
    sub: str
    # Lo que le queda a una key, en segundos; ``None`` si no existe.
    ttl: Callable[[str], Awaitable[float | None]]

    async def epoch(self) -> tuple[int, float] | None:
        """La copia y lo que le queda."""
        copy = (await self.store.session_status(None, None, self.sub)).user_epoch
        left = await self.ttl(token_store_module._epoch_key(self.sub))
        assert (copy is None) is (left is None)
        return None if copy is None or left is None else (copy, left)


def _in_memory(sub: str) -> _Case:
    store = InMemoryTokenStore()

    async def ttl(key: str) -> float | None:
        for expiry in (
            store._epochs.get(key, (0, None))[1],
            store._reset_cuts.get(key, (0, None))[1],
            store._reset_codes.get(key, [0, 0, None])[2],
        ):
            if expiry is not None:
                return float(expiry) - store._now()
        return None

    return _Case(store, sub, ttl)


@pytest_asyncio.fixture(
    params=["memory", pytest.param("redis", marks=pytest.mark.integration)],
)
async def case(request: pytest.FixtureRequest) -> AsyncIterator[_Case]:
    sub = str(uuid.uuid4())
    if request.param == "memory":
        yield _in_memory(sub)
        return
    # Como en ``app/main.py``: sin ``decode_responses``.
    client = aioredis.from_url(request.getfixturevalue("redis_url"))

    async def ttl(key: str) -> float | None:
        left = await client.pttl(key)
        assert left != -1, "la key quedó sin vencimiento"
        return None if left < 0 else left / 1000

    try:
        yield _Case(RedisTokenStore(client), sub, ttl)
    finally:
        keys = [key async for key in client.scan_iter(match=f"*{sub}*")]
        if keys:
            await client.delete(*keys)
        await client.aclose()


# ---------- época ----------


async def test_subir_la_copia(case: _Case) -> None:
    raise_epoch = case.store.raise_user_epoch
    assert await raise_epoch(case.sub, 3, ttl_seconds=100) is None

    # Una escritura tardía de una época vieja no la baja ni le cambia la vida.
    before = await raise_epoch(case.sub, 2, ttl_seconds=900)
    assert before is not None
    assert before.epoch == 3
    assert before.ttl_ms == pytest.approx(100_000, abs=5_000)
    assert await case.epoch() == (3, pytest.approx(100, abs=5))

    # Con la misma época se renueva.
    await raise_epoch(case.sub, 3, ttl_seconds=500)
    assert await case.epoch() == (3, pytest.approx(500, abs=5))
    await raise_epoch(case.sub, 4, ttl_seconds=200)
    assert await case.epoch() == (4, pytest.approx(200, abs=5))


async def test_restaurar_la_copia(case: _Case) -> None:
    await case.store.raise_user_epoch(case.sub, 3, ttl_seconds=100)
    before = await case.store.raise_user_epoch(case.sub, 4, ttl_seconds=900)

    # Otro corte ya la cambió: no la toca.
    await case.store.restore_user_epoch(case.sub, 5, EpochCopy(1, 1_000))
    assert await case.epoch() == (4, pytest.approx(900, abs=5))

    # Vuelve la de antes, con la vida que le quedaba.
    await case.store.restore_user_epoch(case.sub, 4, before)
    assert await case.epoch() == (3, pytest.approx(100, abs=5))

    # Sin una anterior, se borra.
    await case.store.restore_user_epoch(case.sub, 3, None)
    assert await case.epoch() is None


async def test_bajar_la_copia(case: _Case) -> None:
    # Sin copia no crea ninguna.
    await case.store.lower_user_epoch(case.sub, 1)
    assert await case.epoch() is None

    await case.store.raise_user_epoch(case.sub, 3, ttl_seconds=100)
    for epoch in (3, 4):
        await case.store.lower_user_epoch(case.sub, epoch)
        assert await case.epoch() == (3, pytest.approx(100, abs=5))

    # Baja sin borrarse y con la misma vida: lo que ya estaba cortado sigue cortado.
    await case.store.lower_user_epoch(case.sub, 2)
    assert await case.epoch() == (2, pytest.approx(100, abs=5))


# ---------- códigos de recuperación ----------


def _ms(offset: int = 0) -> int:
    return int(time.time() * 1000) + offset


async def test_cortar_los_codigos_de_recuperacion(case: _Case) -> None:
    async def put(code: str, requested_at_ms: int) -> bool:
        return await case.store.put_password_reset_code(
            case.sub, code, ttl_seconds=900, requested_at_ms=requested_at_ms
        )

    async def use(code: str) -> bool:
        return await case.store.consume_password_reset_code(case.sub, code, max_attempts=3)

    assert await put("PENDIENTE", _ms())
    assert await case.ttl(token_store_module._password_reset_key(case.sub)) == pytest.approx(
        900, abs=5
    )
    before_cut = _ms(-1_000)
    await case.store.drop_password_reset_code(case.sub)

    # El que estaba guardado ya no sirve, y uno pedido antes del corte no se guarda.
    assert not await use("PENDIENTE")
    assert not await put("TARDE", before_cut)
    assert not await use("TARDE")
    assert await case.ttl(token_store_module._password_reset_cut_key(case.sub)) == pytest.approx(
        PASSWORD_RESET_CUT_TTL_SECONDS, abs=5
    )

    # Uno pedido después sí, y se usa una sola vez.
    assert await put("NUEVO", _ms(60_000))
    assert await use("NUEVO")
    assert not await use("NUEVO")


async def test_el_codigo_se_gasta_al_tope_de_intentos(case: _Case) -> None:
    async def use(code: str) -> bool:
        return await case.store.consume_password_reset_code(case.sub, code, max_attempts=3)

    for wrong, valid in ((2, True), (3, False)):
        # Uno nuevo reemplaza al anterior y reinicia los intentos.
        assert await case.store.put_password_reset_code(
            case.sub, "BUENO", ttl_seconds=900, requested_at_ms=_ms()
        )
        for _ in range(wrong):
            assert not await use("MALO")
        assert await use("BUENO") is valid
