"""El uso de ``GET /v1/billing/me`` en porcentaje: 100 solo si se llegó al tope."""

from __future__ import annotations

import pytest

from app.services.billing import _percent


@pytest.mark.parametrize(
    ("used", "limit", "expected"),
    [
        (0, 1800, 0),
        (1799, 1800, 99),  # queda un segundo: todavía no es el tope
        (1800, 1800, 100),
        (5000, 1800, 100),
        (1_990_001, 2_000_000.0, 99),
        (2_000_000, 2_000_000.0, 100),
        (14, 50, 28),  # 14 / 50 * 100 da 28.000000000000004
        (29, 100, 29),  # 29 / 100 * 100 da 28.999999999999996
        (10, 0, 0),
    ],
)
def test_percent_rounds_down(used: int, limit: float, expected: int) -> None:
    assert _percent(used, limit) == expected
