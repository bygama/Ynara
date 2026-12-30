"""Registro de lo que hicieron las tools de un turno, para el historial del modelo.

El turno del modelo se guardaba solo como texto. En el turno siguiente el modelo leía
su propio «Listo, agendado», listaba la agenda, no encontraba el evento (lo había
borrado él mismo dos turnos después) y se disculpaba por confirmar algo que «no
ejecutó». Con este registro, el historial dice qué se ejecutó de verdad.

- ``compact_actions``: de las ``actions`` crudas del tool loop a ``TurnAction``
  (nombre, estado, id opaco, efecto). Las lecturas (listados, búsquedas) no dejan
  registro: no cambian nada y su resultado ya no vale en el turno siguiente.
- ``render_actions_line``: la línea que se agrega al mensaje del modelo en el
  historial. Determinista (sale solo de lo guardado), para que el historial sea el
  mismo byte a byte de un turno al otro y el prefijo cacheado siga sirviendo.
- ``lasting_actions`` y ``render_replaced_actions_line``: al reemplazar intercambios
  (regenerar o editar, #632) se borra su registro pero no sus efectos; el turno nuevo
  lleva en su contexto lo que ya quedó hecho y lo guarda junto con lo suyo.
- ``keeps_turn``: un turno sin texto se guarda si dejó un efecto de fila (``lasting_actions``)
  o un ``memory.add`` ok, cuya escritura hace la consolidación del turno guardado (#650, #655).

Sin contenido del usuario (regla #4a): ni títulos, ni textos, ni horarios. El texto de
la respuesta, que va al lado en el historial, ya nombra la cosa en palabras.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from uuid import UUID

from app.llm.actions_line import ACTIONS_LINE_PREFIX
from app.llm.prompts.instructions import REPLACED_ACTIONS_PREFIX
from app.schemas.conversation_turn import TurnAction

# Acciones de alta: el resto de las tools con ``id`` en el resultado editan una fila.
_CREATE_VERBS = frozenset({"create_event", "create_task", "set"})
# Efectos que siguen en pie después de borrar el turno que los hizo (``lasting_actions``).
_LASTING_EFFECTS = frozenset({"created", "changed", "deleted"})
# Tools cuyo efecto lo hace la consolidación del turno guardado, no la tool: un acuse ok de
# estas deja algo por hacer aunque no sea un efecto de fila (``keeps_turn``).
_CONSOLIDATED_WRITES = frozenset({"memory.add"})
# Tope del registro que arrastra un turno que reemplaza intercambios: las entradas netas
# más recientes. Cada turno tiene a lo sumo 8 llamadas con efecto (ADR-039 D3), así que solo
# se llega editando un mensaje viejo de una conversación con muchas acciones.
CARRIED_ACTIONS_MAX = 16

_NAME_MAX = 64

# Nombre de una tool que ningún registry conoce: el que inventó el modelo es texto libre
# y puede arrastrar contenido del usuario (regla #4a), así que no se guarda ni se loguea.
UNKNOWN_TOOL = "unknown"
# Forma de los nombres del registry (``calendar.create_event``, ``memory.add``).
_REGISTRY_NAME = re.compile(r"[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*")

_STATUS_TEXT = {
    "ok": "ok",
    "error": "error",
    "confirmation_required": "pidió confirmación, sin efecto",
    "not_wired": "no disponible",
}
_EFFECT_TEXT = {
    "created": "creado",
    "changed": "cambiado",
    "unchanged": "sin cambios",
    "deleted": "borrado",
}


def _opaque_id(value: object) -> str | None:
    """El id si es un UUID; cualquier otra cosa no se guarda (podría ser texto libre)."""
    if not isinstance(value, str):
        return None
    try:
        return str(UUID(value))
    except ValueError:
        return None


def _row_id(value: object) -> str | None:
    """El ``id`` de una fila devuelta por una tool (dict con ``id``)."""
    return _opaque_id(value.get("id")) if isinstance(value, Mapping) else None


def _argument_id(arguments: object) -> str | None:
    """El id al que apuntaba una llamada fallida (``id``, ``event_id``, ``task_id``…)."""
    if not isinstance(arguments, Mapping):
        return None
    for key, value in arguments.items():
        if isinstance(key, str) and (key == "id" or key.endswith("_id")):
            found = _opaque_id(value)
            if found is not None:
                return found
    return None


def known_tool_name(name: object, result: object) -> str:
    """``name`` si es una tool del registry; si no, ``UNKNOWN_TOOL``.

    El veredicto es el del tool loop: una llamada a una tool que ningún registry tiene
    vuelve con el error ``unknown_tool`` (``_execute_anywhere``). Además el nombre tiene
    que tener la forma de los del registry, por si un resultado llega sin ese error.
    """
    if not isinstance(name, str) or not _REGISTRY_NAME.fullmatch(name):
        return UNKNOWN_TOOL
    if len(name) > _NAME_MAX:
        return UNKNOWN_TOOL
    if isinstance(result, Mapping):
        error = result.get("error")
        if isinstance(error, Mapping) and error.get("code") == "unknown_tool":
            return UNKNOWN_TOOL
    return name


def _compact(name: str, arguments: object, result: Mapping[str, object]) -> TurnAction | None:
    """Una acción cruda del tool loop a ``TurnAction``; ``None`` si fue una lectura."""
    error = result.get("error")
    if isinstance(error, Mapping):
        code = error.get("code")
        return TurnAction(
            name=name,
            status="error",
            code=code[:_NAME_MAX] if isinstance(code, str) else None,
            id=_argument_id(arguments),
        )
    status = result.get("status")
    if status == "confirmation_required":
        target_id = _row_id(result.get("target")) or _row_id(result)
        return TurnAction(name=name, status=status, id=target_id)
    if status == "not_wired":
        return TurnAction(name=name, status=status)
    if "deleted" in result:
        deleted = result["deleted"]
        row_id = _row_id(deleted) if isinstance(deleted, Mapping) else _row_id(result)
        return TurnAction(name=name, status="ok", id=row_id, effect="deleted")
    if isinstance(result.get("changed"), bool):
        effect = "changed" if result["changed"] else "unchanged"
        return TurnAction(name=name, status="ok", id=_row_id(result), effect=effect)
    row_id = _row_id(result)
    if row_id is not None:
        verb = name.rsplit(".", 1)[-1]
        effect = "created" if verb in _CREATE_VERBS else "changed"
        if effect == "created" and result.get("created") is False:
            # Las altas son idempotentes: si ya existía una igual devuelven esa fila con
            # ``created: False``. No se creó nada, y no es un efecto que deba sobrevivir (#664).
            effect = "unchanged"
        return TurnAction(name=name, status="ok", id=row_id, effect=effect)
    if status == "ok":
        # ``memory.add``: acusa recibo; la escritura la hace la consolidación después.
        return TurnAction(name=name, status="ok")
    return None


def compact_actions(actions: Sequence[Mapping[str, object]]) -> list[TurnAction] | None:
    """Las ``actions`` del tool loop (``{id, name, arguments, result}``) como registro.

    Devuelve ``None`` si ninguna dejó registro (sin tools, o solo lecturas): la columna
    queda en NULL y el historial no suma la línea.
    """
    compacted: list[TurnAction] = []
    for action in actions:
        result = action.get("result")
        if not isinstance(result, Mapping):
            continue
        name = known_tool_name(action.get("name"), result)
        record = _compact(name, action.get("arguments"), result)
        if record is not None:
            compacted.append(record)
    return compacted or None


def _render(action: TurnAction) -> str:
    parts = [action.name, _STATUS_TEXT[action.status]]
    if action.code is not None:
        parts[-1] = f"error {action.code}"
    if action.effect is not None:
        parts.append(_EFFECT_TEXT[action.effect])
    if action.id is not None:
        parts.append(f"id={action.id}")
    return ", ".join(parts)


def _render_all(actions: Iterable[TurnAction]) -> str:
    return "; ".join(_render(action) for action in actions)


def render_actions_line(actions: Sequence[TurnAction]) -> str:
    """La línea del registro, en el orden en que corrieron las tools.

    Ejemplo: ``[Registro interno de las tools de este turno, no lo repitas:
    calendar.create_event, ok, creado, id=…; calendar.delete_event, ok, borrado, id=…]``.
    """
    return f"{ACTIONS_LINE_PREFIX}{_render_all(actions)}]"


def _net_effect(row_actions: list[TurnAction]) -> TurnAction | None:
    """El efecto neto de las acciones sobre una misma fila, en el orden en que corrieron.

    Creada y borrada adentro del registro: nada. Creada (y quizás cambiada): la alta.
    Existía antes y se borró: la baja. Existía antes y solo se cambió: el último cambio.
    """
    deleted = next((action for action in row_actions if action.effect == "deleted"), None)
    if row_actions[0].effect == "created":
        return None if deleted is not None else row_actions[0]
    return deleted if deleted is not None else row_actions[-1]


def lasting_actions(actions: Iterable[TurnAction]) -> list[TurnAction]:
    """El efecto neto, por fila, de las altas, cambios y bajas de ``actions``.

    Es lo que un turno reemplazado (``drop_last_turns``, #632) deja hecho aunque se borre
    su registro. Fuera quedan los errores, las confirmaciones pendientes, lo que no está
    disponible y lo que no cambió nada. También el acuse de ``memory.add``: la memoria la
    extrae la consolidación del texto del turno, y el turno nuevo, con el mismo pedido, la
    vuelve a extraer.

    Se junta por ``id`` (``_net_effect``): un evento creado y borrado adentro de lo
    reemplazado no aparece, para que el modelo no lea «creado» sobre algo que ya no está.
    Cada fila queda en el lugar de su última acción, así el tope (las últimas
    ``CARRIED_ACTIONS_MAX`` entradas) se queda con las filas tocadas más tarde; una acción
    sin ``id`` queda tal cual, en su lugar.
    """
    loose: list[tuple[int, TurnAction | None]] = []
    by_row: dict[str, list[TurnAction]] = {}
    last_touch: dict[str, int] = {}
    for index, action in enumerate(actions):
        if action.status != "ok" or action.effect not in _LASTING_EFFECTS:
            continue
        if action.id is None:
            loose.append((index, action))
            continue
        by_row.setdefault(action.id, []).append(action)
        last_touch[action.id] = index
    netted = [(last_touch[row], _net_effect(row_actions)) for row, row_actions in by_row.items()]
    ordered = sorted([*loose, *netted], key=lambda pair: pair[0])
    return [action for _, action in ordered if action is not None][-CARRIED_ACTIONS_MAX:]


def keeps_turn(actions: Sequence[TurnAction]) -> bool:
    """Si un turno sin texto igual se guarda: dejó algo que ya pasó o que está por pasar.

    Es un efecto neto por fila (``lasting_actions``) o el acuse ok de una escritura que
    hace la consolidación (``memory.add``): sin el turno guardado, ``consolidate_turn`` no
    se encola y lo que la tool dijo que iba a recordar no se extrae (#655).

    No cambia ``lasting_actions``: al reemplazar un turno, el acuse de ``memory.add`` no se
    arrastra, porque el turno nuevo, con el mismo pedido, vuelve a consolidar.
    """
    return bool(lasting_actions(actions)) or any(
        action.status == "ok" and action.name in _CONSOLIDATED_WRITES for action in actions
    )


def render_replaced_actions_line(actions: Sequence[TurnAction]) -> str | None:
    """La línea con lo que ya ejecutaron los turnos que este reemplaza, o ``None``.

    Va en el contexto del turno actual (``build_turn_text``), no en el historial: así
    no cambia el prefijo que se cachea ni se guarda como palabras de la persona.
    """
    if not actions:
        return None
    return f"{REPLACED_ACTIONS_PREFIX}{_render_all(actions)}]"


def with_actions_line(content: str, actions: Sequence[TurnAction] | None) -> str:
    """El texto del turno del modelo con la línea del registro al final, si hay."""
    if not actions:
        return content
    return f"{content}\n\n{render_actions_line(actions)}"
