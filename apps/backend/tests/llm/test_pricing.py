"""Tabla de precios y costo estimado (``app/llm/pricing.py``)."""

from __future__ import annotations

from app.llm.pricing import MODEL_PRICES, cost_micros, price_for


def test_sonnet_5_5_prices_per_million_tokens() -> None:
    price = MODEL_PRICES["claude-sonnet-5-5"]
    assert (price.input, price.output, price.cache_read, price.cache_write) == (
        2.00,
        10.00,
        0.10,
        2.50,
    )


def test_haiku_5_5_prices_per_million_tokens() -> None:
    price = MODEL_PRICES["claude-haiku-5-5"]
    assert (price.input, price.output, price.cache_read, price.cache_write) == (
        0.10,
        0.50,
        0.01,
        0.125,
    )


def test_price_for_exact_prefix_and_unknown() -> None:
    assert price_for("claude-sonnet-5-5") is MODEL_PRICES["claude-sonnet-5-5"]
    assert price_for("claude-sonnet-5-5-20261001") is MODEL_PRICES["claude-sonnet-5-5"]
    assert price_for("claude-sonnet-5") is None
    assert price_for("org/chat") is None


def test_cost_prices_each_kind_of_token() -> None:
    price = MODEL_PRICES["claude-sonnet-5-5"]
    # 3400 de entrada: 2000 leídos de la caché, 400 escritos y 1000 sin caché.
    micros = cost_micros(
        price,
        prompt_tokens=3400,
        completion_tokens=500,
        cache_read_tokens=2000,
        cache_write_tokens=400,
    )
    assert micros == 1000 * 2 + 2000 * 0.1 + 400 * 2.5 + 500 * 10  # 8200 micro-USD


def test_cost_rounds_up_without_float_noise() -> None:
    price = MODEL_PRICES["claude-sonnet-5-5"]
    assert cost_micros(price, prompt_tokens=3, completion_tokens=0, cache_read_tokens=3) == 1
    assert cost_micros(price, prompt_tokens=30, completion_tokens=0, cache_read_tokens=30) == 3
