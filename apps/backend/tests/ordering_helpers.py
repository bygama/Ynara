"""Helper de los tests de orden total: ids que se insertan fuera de orden.

Los tests de integración de los listados paginados insertan filas empatadas en el
criterio principal (la misma hora) y esperan que salgan por ``id``. Si los ids se
insertaran en orden creciente o decreciente, el test podría pasar sin el desempate
(por el orden de inserción, o por un índice leído al revés). Este orden no es monótono
en ningún sentido.
"""

from __future__ import annotations

from uuid import UUID, uuid4

# Índices de la lista ordenada en el orden en que se insertan: ni creciente ni
# decreciente, y dos ids insertados seguidos nunca son vecinos en el orden final.
_INSERT_ORDER = (2, 0, 4, 1, 3)


def ids_en_desorden() -> list[UUID]:
    """Cinco UUIDs al azar en un orden de inserción que no es monótono.

    El caller los inserta en este orden y compara el resultado con ``sorted(ids)``.
    """
    ordered = sorted(uuid4() for _ in _INSERT_ORDER)
    return [ordered[i] for i in _INSERT_ORDER]
