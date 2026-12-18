"""La voz de lo que escribe la consolidación: los hechos y los momentos de Memoria.

Memoria muestra cada hecho (``semantic_memory.content``) y cada momento
(``episodic_memory.summary``) como una cita que Ynara le dice a la persona. Los prompts
pedían tercera persona («El usuario se llama…»), y el modelo copiaba también la falta
de tildes del prompt. Estos tests fijan la voz que piden ahora: segunda persona, voseo
y tildes. No prueban que el modelo la siga, y todavía ninguna eval lo mide: el
corrector de ``memory_extraction`` (``evals/``) no mira en qué persona quedó el hecho.
"""

from __future__ import annotations

import re

import pytest

from app.llm.memory_engine import (
    _EXTRACTION_SYSTEM,
    _EXTRACTION_USER_TMPL,
    _SUMMARY_SYSTEM,
    _SUMMARY_USER_TMPL,
    _parse_ops,
    _parse_summary,
)

# Nombrar a la persona o a Ynara en tercera persona: no es como Ynara le habla a nadie.
_THIRD_PERSON = re.compile(r"\b(?:el|la|al|del)\s+(?:usuari[oa]|asistente)\b|\bynara\b", re.I)

_PROMPTS = [
    pytest.param(_EXTRACTION_SYSTEM, id="extraccion"),
    pytest.param(_SUMMARY_SYSTEM, id="resumen"),
]


def _output_example(system: str) -> str:
    """El ejemplo de ``FORMATO DE SALIDA`` del prompt, tal como lo lee el modelo."""
    after = system.split("FORMATO DE SALIDA", 1)[1].split("\n", 1)[1]
    return after.split("\n\n", 1)[0].strip()


@pytest.mark.parametrize("system", _PROMPTS)
def test_the_prompt_asks_for_second_person_with_voseo_and_accents(system: str) -> None:
    normalized = " ".join(system.split())
    assert "segunda persona" in normalized
    assert "voseo rioplatense" in normalized
    assert "con tildes" in normalized
    assert "tercera persona" not in normalized
    assert 'Nunca escribas "el usuario", "la usuaria", "el asistente" ni "Ynara"' in normalized


@pytest.mark.parametrize(
    "text",
    [
        pytest.param(_EXTRACTION_SYSTEM, id="extraccion"),
        pytest.param(_EXTRACTION_USER_TMPL, id="extraccion-turno"),
        pytest.param(_SUMMARY_SYSTEM, id="resumen"),
        pytest.param(_SUMMARY_USER_TMPL, id="resumen-transcript"),
    ],
)
def test_the_prompt_is_written_with_accents_and_voseo(text: str) -> None:
    """El modelo imita el texto que lee: el prompt no puede ir sin tildes ni en tuteo."""
    unaccented_words = (
        "unica",
        "conversacion",
        "sesion",
        "informacion",
        "episodica",
        "episodico",
        "habitos",
        "medicos",
        "explicito",
        "validos",
        "parrafo",
        "Nada mas",
    )
    for unaccented in unaccented_words:
        assert re.search(rf"\b{unaccented}\b", text) is None, unaccented
    for tuteo in ("Devuelve", "devuelve", "Usa ", "extrae", "incluye", "resumi "):
        assert tuteo not in text, tuteo


def test_the_extraction_example_parses_and_speaks_to_the_person() -> None:
    ops = _parse_ops(_output_example(_EXTRACTION_SYSTEM))
    assert [(op.op, op.layer) for op in ops] == [
        ("ADD", "semantic"),
        ("ADD", "procedural"),
        ("NOOP", "semantic"),
    ]
    fact = ops[0].content
    assert fact == "Trabajás como médico pediatra."
    assert _THIRD_PERSON.search(fact) is None


def test_the_summary_example_parses_and_speaks_to_the_person() -> None:
    summary = _parse_summary(_output_example(_SUMMARY_SYSTEM))
    assert summary.summary.startswith("Me contaste que")
    assert _THIRD_PERSON.search(summary.summary) is None
    assert summary.topics == {"temas": ["..."]}


def test_every_good_example_in_the_prompts_speaks_to_the_person() -> None:
    """Los ejemplos de «Bien» y los del formato no nombran a la persona en tercera."""
    good_lines = [
        line for line in _EXTRACTION_SYSTEM.splitlines() if line.strip().startswith("- Bien:")
    ]
    assert good_lines
    examples = [
        *good_lines,
        *(op.content for op in _parse_ops(_output_example(_EXTRACTION_SYSTEM))),
        _parse_summary(_output_example(_SUMMARY_SYSTEM)).summary,
    ]
    for example in examples:
        assert _THIRD_PERSON.search(example) is None, example


def test_the_input_labels_stay_as_the_transcript_writes_them() -> None:
    """El prompt del resumen nombra a «Usuario» y «Asistente», los del transcript."""
    assert '"Usuario" es la persona' in " ".join(_SUMMARY_SYSTEM.split())
    assert '"Asistente" es Ynara' in " ".join(_SUMMARY_SYSTEM.split())
    assert "[MENSAJE DEL USUARIO]" in _EXTRACTION_USER_TMPL
    assert "[RESPUESTA DEL ASISTENTE]" in _EXTRACTION_USER_TMPL
