"""Fan-out de la reconciliación diaria del cobro (ADR-043), sin DB.

Sin credenciales no abre la base ni encola nada; con credenciales (aunque el cobro esté
apagado: las suscripciones que ya existen se siguen mirando) encola una task por suscripción
viva, escalonadas. El re-pedido y la aplicación contra Postgres están en
``tests/api/test_billing_integration.py``.
"""

from __future__ import annotations

import uuid
from unittest.mock import MagicMock

import pytest
from pydantic import SecretStr

from app.workflows import billing_reconcile
from tests.mercadopago_fakes import billing_settings

_NO_CREDENTIALS = {"mp_access_token": SecretStr("")}


def test_without_credentials_does_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = billing_settings(enabled=True, **_NO_CREDENTIALS)
    monkeypatch.setattr(billing_reconcile, "get_settings", lambda: settings)
    live_ids = MagicMock()
    apply_async = MagicMock()
    monkeypatch.setattr(billing_reconcile, "_live_subscription_ids", live_ids)
    monkeypatch.setattr(billing_reconcile.reconcile_subscription, "apply_async", apply_async)

    billing_reconcile.reconcile_subscriptions.run()

    live_ids.assert_not_called()
    apply_async.assert_not_called()


@pytest.mark.parametrize("enabled", [True, False])
def test_with_credentials_enqueues_one_task_per_live_subscription(
    monkeypatch: pytest.MonkeyPatch, enabled: bool
) -> None:
    ids = [uuid.uuid4(), uuid.uuid4()]

    async def _ids() -> list[uuid.UUID]:
        return ids

    settings = billing_settings(enabled=enabled)
    monkeypatch.setattr(billing_reconcile, "get_settings", lambda: settings)
    monkeypatch.setattr(billing_reconcile, "_live_subscription_ids", _ids)
    apply_async = MagicMock()
    monkeypatch.setattr(billing_reconcile.reconcile_subscription, "apply_async", apply_async)

    billing_reconcile.reconcile_subscriptions.run()

    calls = [call.kwargs for call in apply_async.call_args_list]
    assert calls == [
        {"args": [str(ids[0])], "countdown": 0},
        {"args": [str(ids[1])], "countdown": 1},
    ]


async def test_one_without_credentials_does_not_touch_anything() -> None:
    applied = await billing_reconcile._async_reconcile_one(
        uuid.uuid4(), settings=billing_settings(enabled=True, **_NO_CREDENTIALS)
    )
    assert applied is False
