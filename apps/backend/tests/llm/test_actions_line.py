"""La línea del registro de acciones no le llega a la persona (``app/llm/actions_line.py``).

El modelo ve esa línea en su historial y puede imitarla. ``strip_actions_lines`` la saca
del texto entero y ``ActionsLineFilter`` del texto que sale de a pedazos, sin mostrar
nunca su comienzo.
"""

from __future__ import annotations

import pytest

from app.llm.actions_line import (
    ACTIONS_LINE_PREFIX,
    ActionsLineFilter,
    is_actions_line,
    strip_actions_lines,
)

_ECHO = f"{ACTIONS_LINE_PREFIX}calendar.create_event, ok, creado, id=abc]"


@pytest.mark.parametrize(
    "line",
    [
        _ECHO,
        f"   {_ECHO}",
        f"- {_ECHO}",
        f"> {_ECHO}",
        f"**{_ECHO}**",
        f"`{_ECHO}`",
        "Registro interno de las tools de este turno, no lo repitas: x]",
        "[REGISTRO INTERNO DE LAS TOOLS: algo]",
    ],
)
def test_variants_count_as_the_record_line(line: str) -> None:
    assert is_actions_line(line)


@pytest.mark.parametrize(
    "line",
    ["Listo, agendado.", "Registro de gastos del mes", "- [ ] comprar pan", "", "[1] nota"],
)
def test_ordinary_lines_are_not_the_record_line(line: str) -> None:
    assert not is_actions_line(line)


def test_strip_removes_the_echoed_line_and_trailing_blank() -> None:
    assert strip_actions_lines(f"Listo, agendado.\n\n{_ECHO}") == "Listo, agendado."
    assert strip_actions_lines(f"{_ECHO}\nListo.") == "Listo."


def test_strip_leaves_text_without_the_line_untouched() -> None:
    text = "  Hola.\n\nTodo bien.  "
    assert strip_actions_lines(text) == text


def _stream(chunks: list[str]) -> list[str]:
    line_filter = ActionsLineFilter()
    shown = [line_filter.feed(chunk) for chunk in chunks]
    shown.append(line_filter.flush())
    return shown


@pytest.mark.parametrize("size", [1, 2, 3, 7, 1000])
def test_filter_drops_the_line_at_any_chunk_size(size: int) -> None:
    text = f"Listo, agendado.\n\n{_ECHO}\nAlgo más."
    chunks = [text[i : i + size] for i in range(0, len(text), size)]

    shown = _stream(chunks)

    assert "".join(shown) == "Listo, agendado.\n\nAlgo más."
    # Ningún pedazo mostrado tiene el comienzo del registro.
    assert not any("Reg" in piece for piece in shown)


def test_filter_drops_a_trailing_line_without_newline() -> None:
    assert "".join(_stream(["Hecho.\n", _ECHO[:20], _ECHO[20:]])) == "Hecho.\n"


def test_filter_holds_only_while_the_line_could_be_the_record() -> None:
    line_filter = ActionsLineFilter()

    assert line_filter.feed("[Re") == ""
    assert line_filter.feed("cordá") == "[Recordá"
    assert line_filter.feed(" el pan") == " el pan"
    assert line_filter.flush() == ""


def test_filter_flushes_a_held_prefix_that_never_completed() -> None:
    line_filter = ActionsLineFilter()

    assert line_filter.feed("Reg") == ""
    assert line_filter.flush() == "Reg"


def test_flush_resets_so_the_next_segment_shows() -> None:
    """Un tramo que era solo el eco, sin salto final, no se come el tramo siguiente."""
    line_filter = ActionsLineFilter()

    assert line_filter.feed(_ECHO) == ""
    assert line_filter.flush() == ""
    assert line_filter.feed("Listo, te agendé el café.") == "Listo, te agendé el café."
    assert line_filter.flush() == ""


def test_flush_resets_for_a_separator_and_a_text_block() -> None:
    """Después del eco, el separador entre tramos y un bloque entero salen tal cual."""
    line_filter = ActionsLineFilter()
    line_filter.feed(_ECHO[:30])
    line_filter.feed(_ECHO[30:])
    assert line_filter.flush() == ""

    shown = line_filter.feed("\n\n") + line_filter.feed("Fallback text") + line_filter.flush()

    assert shown == "\n\nFallback text"
