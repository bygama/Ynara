"""Precios de los modelos por millón de tokens y el costo estimado de un uso.

La única tabla de precios del backend: el tope diario en plata (``CHAT_DAILY_COST_LIMIT_USD``)
y el costo que se guarda en ``llm_usage_daily`` salen de acá. Para cambiar un precio o
agregar un modelo, se edita ``MODEL_PRICES``.

Las claves son el id concreto que informa el proveedor (``model_name``), no el alias. Un
id con sufijo de versión (``claude-sonnet-5-5-20261001``) usa el precio de su prefijo más
largo. Un modelo que no está en la tabla no tiene precio: su uso se cuenta en tokens contra
``CHAT_DAILY_TOKEN_LIMIT`` (``app/services/usage.py``).

El costo va en micro-USD enteros (1 USD = 1.000.000): con precios en USD por millón de
tokens, ``tokens x precio`` ya da micro-USD. Se redondea para arriba: un tope no puede
quedar corto por redondeo.

Fuente de los precios: la tabla de precios de la API de Anthropic (consultada el
2026-12-08): entrada, salida y lectura de caché tal cual. La escritura de caché es la de 5
minutos, 1,25x la entrada, la única que usa el cliente (``_anthropic_wire.py``,
``cache_control`` sin ``ttl``). Opus 5.5 está por si un alias pasa a usarlo.

Haiku 5.5 (consultado el 2026-12-27) tiene dos tarifas según el largo del prompt: esta es
la de hasta 100.000 tokens. Pasado ese largo todo cuesta 5 veces más y el costo queda corto.
Un turno normal del chat no llega; sí puede pasarse el resumen de una sesión muy larga, que
manda la conversación entera, o un turno con muchos resultados de tools.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

MICROS_PER_USD = 1_000_000


@dataclass(frozen=True)
class ModelPrice:
    """USD por millón de tokens de cada clase."""

    input: float
    output: float
    cache_read: float
    cache_write: float


MODEL_PRICES: dict[str, ModelPrice] = {
    "claude-sonnet-5-5": ModelPrice(input=2.00, output=10.00, cache_read=0.10, cache_write=2.50),
    "claude-haiku-5-5": ModelPrice(input=0.10, output=0.50, cache_read=0.01, cache_write=0.125),
    "claude-opus-5-5": ModelPrice(input=4.00, output=20.00, cache_read=0.20, cache_write=5.00),
}


def price_for(model: str) -> ModelPrice | None:
    """El precio de ``model`` (exacto o por el prefijo más largo), o ``None`` si no hay."""
    if model in MODEL_PRICES:
        return MODEL_PRICES[model]
    matches = [key for key in MODEL_PRICES if model.startswith(f"{key}-")]
    return MODEL_PRICES[max(matches, key=len)] if matches else None


def cost_micros(
    price: ModelPrice,
    *,
    prompt_tokens: int,
    completion_tokens: int,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
) -> int:
    """Costo estimado en micro-USD. ``prompt_tokens`` incluye lo leído y escrito en caché."""
    uncached = max(prompt_tokens - cache_read_tokens - cache_write_tokens, 0)
    micros = (
        uncached * price.input
        + cache_read_tokens * price.cache_read
        + cache_write_tokens * price.cache_write
        + completion_tokens * price.output
    )
    # El ``round`` saca el ruido del punto flotante (0,1 x 3 = 0,30000000000000004)
    # antes de redondear para arriba.
    return math.ceil(round(micros, 6))
