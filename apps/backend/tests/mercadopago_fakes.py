"""Mercado Pago de mentira para los tests del cobro (ADR-043), sobre ``httpx.MockTransport``.

Guarda los preapprovals en memoria y responde la API de Suscripciones que usa Ynara:
``POST /preapproval``, ``GET``/``PUT /preapproval/{id}`` y ``GET /authorized_payments/{id}``.
Cada preapproval lleva el ``auto_recurring`` del plan propio y un ``summarized`` sin cobros
hasta que el test llama a ``charge``. ``fail_with`` fuerza un status en el próximo pedido.
Datos sintéticos; firma de webhook con la clave de mentira ``WEBHOOK_SECRET``.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from pydantic import SecretStr

from app.core.config import Settings, get_settings
from app.integrations.mercadopago import MercadoPagoClient

ACCESS_TOKEN = "TEST-token-de-mentira"
WEBHOOK_SECRET = "secreto-de-webhook-de-mentira"
BASE_URL = "https://api.mercadopago.test"
PRICE_ARS = 6900


def billing_settings(*, enabled: bool = True, **updates: Any) -> Settings:
    """La config de siempre con credenciales de mentira y el cobro prendido (o no)."""
    return get_settings().model_copy(
        update={
            "billing_enabled": enabled,
            "mp_access_token": SecretStr(ACCESS_TOKEN),
            "mp_webhook_secret": SecretStr(WEBHOOK_SECRET),
            "mp_api_base_url": BASE_URL,
            "web_app_url": "https://app.ynara.test",
            "billing_premium_price_ars": PRICE_ARS,
            "billing_grace_days": 3,
            **updates,
        }
    )


def sign(*, data_id: str | None, request_id: str | None, ts: str | None = None) -> str:
    """El ``x-signature`` que mandaría Mercado Pago con ``WEBHOOK_SECRET`` (``ts`` = ahora)."""
    ts = ts if ts is not None else str(int(time.time()))
    manifest = ""
    if data_id:
        manifest += f"id:{data_id.lower()};"
    if request_id:
        manifest += f"request-id:{request_id};"
    manifest += f"ts:{ts};"
    digest = hmac.new(WEBHOOK_SECRET.encode(), manifest.encode(), hashlib.sha256).hexdigest()
    return f"ts={ts},v1={digest}"


class FakeMercadoPago:
    """Estado de los preapprovals y los cobros, y registro de los pedidos."""

    def __init__(self) -> None:
        self.preapprovals: dict[str, dict[str, Any]] = {}
        self.payments: dict[str, dict[str, Any]] = {}
        self.requests: list[httpx.Request] = []
        self.fail_with: int | None = None
        self._next = 0

    def client(self) -> MercadoPagoClient:
        http = httpx.AsyncClient(transport=httpx.MockTransport(self._handle))
        return MercadoPagoClient(http, access_token=ACCESS_TOKEN, base_url=BASE_URL)

    def set_status(
        self, preapproval_id: str, status: str, *, next_payment_date: datetime | None = None
    ) -> None:
        entry = self.preapprovals[preapproval_id]
        entry["status"] = status
        if next_payment_date is not None:
            entry["next_payment_date"] = next_payment_date.isoformat()

    def charge(self, preapproval_id: str, *, at: datetime) -> None:
        """Un cobro aprobado del preapproval: queda en su ``summarized``."""
        summarized = self.preapprovals[preapproval_id]["summarized"]
        summarized["charged_quantity"] += 1
        summarized["last_charged_date"] = at.isoformat()

    def add_payment(
        self, payment_id: str, preapproval_id: str, *, approved: bool, at: datetime
    ) -> None:
        """Un cobro autorizado (lo que lee ``GET /authorized_payments/{id}``)."""
        self.payments[payment_id] = {
            "id": int(payment_id),
            "preapproval_id": preapproval_id,
            "status": "processed" if approved else "recycling",
            "debit_date": at.isoformat(),
            "payment": {"id": 1, "status": "approved" if approved else "rejected"},
        }

    def add(
        self,
        *,
        external_reference: str,
        status: str = "pending",
        next_payment_date: datetime | None = None,
        amount: float = PRICE_ARS,
    ) -> str:
        """Un preapproval que ya existe en Mercado Pago (para webhooks y sync)."""
        self._next += 1
        preapproval_id = f"{self._next:032x}"
        self.preapprovals[preapproval_id] = {
            "id": preapproval_id,
            "status": status,
            "external_reference": external_reference,
            "next_payment_date": (
                next_payment_date or datetime.now(UTC) + timedelta(days=30)
            ).isoformat(),
            "init_point": (
                "https://www.mercadopago.com.ar/subscriptions/checkout"
                f"?preapproval_id={preapproval_id}"
            ),
            "auto_recurring": {
                "frequency": 1,
                "frequency_type": "months",
                "transaction_amount": amount,
                "currency_id": "ARS",
            },
            "summarized": {"charged_quantity": 0, "last_charged_date": None},
        }
        return preapproval_id

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail_with is not None:
            status, self.fail_with = self.fail_with, None
            return httpx.Response(status, json={"message": "falla de mentira"})
        path = request.url.path
        if request.method == "POST" and path == "/preapproval":
            body = json.loads(request.content)
            preapproval_id = self.add(
                external_reference=body["external_reference"],
                amount=body["auto_recurring"]["transaction_amount"],
            )
            return httpx.Response(201, json=self.preapprovals[preapproval_id])
        if path.startswith("/preapproval/"):
            preapproval_id = path.removeprefix("/preapproval/")
            entry = self.preapprovals.get(preapproval_id)
            if entry is None:
                return httpx.Response(404, json={"message": "not found"})
            if request.method == "PUT":
                entry.update(json.loads(request.content))
            return httpx.Response(200, json=entry)
        if path.startswith("/authorized_payments/"):
            payment = self.payments.get(path.removeprefix("/authorized_payments/"))
            if payment is None:
                return httpx.Response(404, json={"message": "not found"})
            return httpx.Response(200, json=payment)
        return httpx.Response(404, json={"message": "ruta desconocida"})
