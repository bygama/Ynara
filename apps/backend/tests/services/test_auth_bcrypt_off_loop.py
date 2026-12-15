"""bcrypt del login y del registro corre fuera del event loop (``asyncio.to_thread``).

bcrypt ocupa el hilo un buen rato: en el event loop frenaría todos los pedidos en curso
(el chat streameando, otros logins). Se verifica que ``verify_password`` y
``hash_password`` corran en otro hilo, con una sesión de mentira (sin DB: la consulta no
es lo que se prueba; los caminos con DB real están en ``test_auth_service.py``).
"""

from __future__ import annotations

import threading

import pytest

from app.models.user import User
from app.services import auth


class _Session:
    """Lo mínimo de ``AsyncSession`` que usan ``authenticate_user`` y ``register_user``."""

    def __init__(self, user: User | None = None) -> None:
        self._user = user
        self.added: list[User] = []

    async def scalar(self, _stmt: object) -> User | None:
        return self._user

    def add(self, user: User) -> None:
        self.added.append(user)

    async def flush(self) -> None:
        return None

    async def refresh(self, _user: User) -> None:
        return None


@pytest.fixture
def bcrypt_threads(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Anota el hilo de cada llamada a bcrypt que hace ``app.services.auth``."""
    threads: list[int] = []

    def verify(plain: str, hashed: str) -> bool:
        threads.append(threading.get_ident())
        return plain == "correcta"

    def hash_(plain: str) -> str:
        threads.append(threading.get_ident())
        return "hash"

    monkeypatch.setattr(auth, "verify_password", verify)
    monkeypatch.setattr(auth, "hash_password", hash_)
    return threads


@pytest.mark.parametrize("password", ["correcta", "otra"])
async def test_login_verifies_off_the_event_loop(bcrypt_threads: list[int], password: str) -> None:
    user = User(email="ana@example.com", password_hash="hash-guardado")

    result = await auth.authenticate_user(
        _Session(user),  # type: ignore[arg-type]
        email="ana@example.com",
        password=password,
    )

    assert (result is user) == (password == "correcta")
    assert len(bcrypt_threads) == 1
    assert threading.get_ident() not in bcrypt_threads


async def test_login_of_unknown_email_also_verifies_off_the_loop(
    bcrypt_threads: list[int],
) -> None:
    """El hash dummy (anti-enumeración por timing) también corre fuera del loop."""
    result = await auth.authenticate_user(
        _Session(None),  # type: ignore[arg-type]
        email="nadie@example.com",
        password="correcta",
    )

    assert result is None
    assert len(bcrypt_threads) == 1
    assert threading.get_ident() not in bcrypt_threads


async def test_register_hashes_off_the_event_loop(bcrypt_threads: list[int]) -> None:
    session = _Session()

    user = await auth.register_user(
        session,  # type: ignore[arg-type]
        email="Ana@Example.com",
        password="secreta-larga",
        display_name=None,
    )

    assert user.password_hash == "hash"
    assert session.added == [user]
    assert len(bcrypt_threads) == 1
    assert threading.get_ident() not in bcrypt_threads
