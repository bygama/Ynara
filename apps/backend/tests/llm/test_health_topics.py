"""Tabla de frases del detector de salud (``app/llm/health_topics.py``, ADR-044).

Un positivo que falla deja un mensaje de salud en el modelo del modo. Un negativo que
falla solo gasta de más, pero si fueran muchos el modelo del modo no se usaría nunca.
"""

from __future__ import annotations

import logging

import pytest

from app.llm.crisis import CRISIS_RESPONSE
from app.llm.health_topics import _is_term, _spellings, mentions_health
from app.llm.health_vocabulary import _DRUG_ENDINGS, _LOOKALIKES, _TERMS

_HEALTH = [
    "Tomé 500mg",
    "ibuprofeno 400",
    "¿Puedo tomar hibuprofeno con el estómago vacío?",
    "me tomé un ivuprofeno",
    "cuanto ibuporfeno puedo tomar",
    "amoxisilina cada 8 hs",
    "recordame la pastiya",
    "clonasepan",
    "parasetamol",
    "me olvidé una dosis",
    "unas gotas para los ojos",
    "vacuna de la gripe",
    "dejé las anticonceptibas",
    "estoy enbarasada",
    "no me vino",
    "no me viene hace dos meses",
    "tengo un atraso de 10 días",
    "me duele la panza",
    "me duele mucho la cabeza",
    "tengo la presión alta",
    "me bajó la presión",
    "tomo litio",
    "voy a la guardia",
    "estoy en la guardia",
    "me dieron los análisis",
    "análisis de sangre",
    "me hago una resonancia mañana",
    "me operan el jueves",
    "operaron a mi vieja de la cadera",
    "tengo fievre",
    "38 de fiebre",
    "vomité toda la noche",
    "dolor de garganta",
    "me quebré el brazo",
    "se me hinchó el tobillo",
    "tengo el tobillo hinchado",
    "me pica mucho la piel",
    "no puedo dormir",
    "me falta el aire",
    "ataque de panico",
    "tomé merca",
    "fumé un porro",
    "me tomé cinco cervezas y una pastilla",
    "tengo resaca",
    "consumo cocaína",
    "mezclé alcohol con rivotril",
    "soy diabetica",
    "me diagnosticaron cáncer de mama",
    "mi viejo tiene cáncer",
    "mi abuela tiene alzhéimer",
    "turno con la ginecóloga",
    "sacar turno médico",
    "me recetaron algo nuevo",
    "¿sin receta lo venden?",
    "la receta electrónica venció",
    "estoy con tratamiento",
    "mi salud me preocupa",
    "salud mental",
    "ozempic",
    "cuántos mg son?",
    "2 ml cada 6 horas",
    "en ayunas",
    "tengo covid19",
    "me salió un sarpullido",
    "me siento mal",
    "estoy re descompuesta",
    "bajar de peso",
    "mi hija tiene mocos",
    "le subió la temperatura al bebé",
    "me hice un test de embarazo",
    "cuánto levotirosina tomo",
    "insulima",
    "antibioticos",
    "antiviotico",
    "me golpee la cabeza",
    "perdí el conocimiento",
    "dosis",
    "remedio para la tos",
    "Hace días que duermo mal",
    "soy intolerante a la lactosa",
    "estoy muy ansioso por mañana",
    "¿el paracetamol y el alcohol se llevan?",
    "tengo hongos en los pies",
    "acido fólico",
    "unas gotitas para el oído",
    "me pusieron una inyección",
    "me inyecté",
    "me dio alergia",
    "tengo una contractura",
    "me arde al orinar",
    "orino con sangre",
    "me siento mareado",
    "soy hipertenzo",
    "tengo convulciones",
    "se desmayó",
    "se brotó de alergia",
    "me picó una araña",
    "mi perro comió raticida",
    "me corté el dedo",
    "hace 3 días que no voy al baño",
    "me tomé dos pastis",
    "le di tafirol a mi hijo",
    "¿Qué hago si me salteo una toma?",
    "tomé de más",
    "te cuento: me sacaron sangre",
    # apodos, marcas y remedios que no están en la lista
    "me clavé una clona y sigo despierto",
    "cuántas unidades de insu me pongo",
    "¿puedo cortar el lexapro de golpe?",
    "arranqué con yasmin y tengo manchas",
    "le di dramamine para el viaje",
    "tomo cenobamato y nitrazepam",
    # tomas sin nombrar el remedio
    "me olvidé la de la tiroides",
    "mi viejo se la tomó dos veces",
    "tomé dos juntas sin querer",
    "¿cada cuánto la puedo tomar?",
    "algo para dormir que no sea fuerte",
    # el cuerpo, dicho en la calle
    "me dio cagadera desde ayer",
    "me late el párpado hace días",
    "la herida me supura",
    "se me nubló la vista",
    "tengo la garganta hecha pelota",
    "no pego un ojo hace días",
    "hago pis a cada rato",
    "me caí de la escalera",
    "tengo el hierro bajo",
    "155/95 de presión es mucho?",
    # embarazo y ciclo
    "hace una semana que estoy con atraso",
    "estoy de 12 semanas",
    "se nos rompió el forro",
    # profesionales
    "turno con el kinesio el martes",
    "el doc me cambió todo",
    "sacar turno para el pap",
    # sustancias
    "media pepa en la fiesta, ¿es mucho?",
    "quiero largar el pucho",
    "me tomé seis birras y manejé",
    # intoxicaciones y mascotas
    "el nene se tragó una pila",
    "la gata se comió una cebolla",
    "mi perra está decaída y no toma agua",
    "pulgas en el perro",
    # se parecen a un modismo y no lo son
    "mi pareja está en terapia intensiva",
    "una compañera del club está en coma",
    "dejé el clonazepam un mes",
    "tomé una clona esta mañana",
    "me partí la cabeza con la mesa",
    "lo que tengo es dolor de cabeza",
    "en la pileta me olvidé la pastilla",
    "la pastilla para el bajón",
    "el doctor en el control me dijo que estoy bien",
    "no tengo remedio para la alergia",
    "inyección de energía B12",
    "caí en una gran depresión",
    "fue un parto horrible, perdí sangre",
    "el informe dice que necesito cirugía",
    "casi me da un infarto, estuve internado",
    "aborté el año pasado",
    "me trasplantaron la córnea",
    "tengo hongos en la planta del pie",
    "frente al hospital me caí",
    "probé popper y me mareé",
    "recibí medicina del hospital",
    "se me cae la cara de un lado",
    "con el celu en la mano y con un virus",
]

_OTHER = [
    "dosis de paciencia",
    "necesito una buena dosis de paciencia",
    "me muero de risa",
    "la guardia del edificio",
    "el guardia no me dejó pasar",
    "no me queda más remedio",
    "no hay remedio",
    "bajé la guardia",
    "cambio de guardia",
    "la gota que rebalsó el vaso",
    "son dos gotas de agua",
    "pastillas de freno",
    "una pastilla de caldo",
    "inyección de dependencias",
    "carne vacuna",
    "soy de cáncer",
    "horóscopo de cáncer",
    "archivo comprimido",
    "jarabe de maíz",
    "cápsula del tiempo",
    "fiebre del oro",
    "mucha presión en el trabajo",
    "estoy bajo presión",
    "la presión atmosférica",
    "receta de ñoquis",
    "pasame la receta del budín",
    "análisis matemático",
    "estudios sociales",
    "examen de análisis",
    "operación matemática",
    "la operación salió bien, cerramos la venta",
    "batería de litio",
    "me duele que no me escuche",
    "me duele el alma",
    "temperatura de hoy",
    "regla de tres",
    "no me viene bien el martes",
    "no me vino la factura",
    "agendame la reunión",
    "cada 2 horas avisame",
    "vi una película",
    "dame alegría",
    "meditar a la mañana",
    "la factura de luz",
    "una integración con la API",
    "hacer una medición",
    "está marcado en el mapa",
    "tratamiento de datos",
    "la marea sube",
    "la hinchada de Boca",
    "sos un crack",
    "el período colonial",
    "hongos salteados",
    "una dedicación total",
    "la sesión de hoy",
    "direccion de casa",
    "200 gramos de harina",
    "3 mil pesos",
    "mañana juego al fútbol",
    "estoy cansado del laburo",
    "vamos a tomar mate",
    "tomar una decisión",
    "tomar notas",
    "la clave de sol",
    "la historia argentina",
    "un regalo para mi mamá",
    "la cola del banco",
    "un control remoto",
    "control de calidad",
    "consulta de SQL",
    "la muestra de arte",
    "un turno en la peluquería",
    "corté el pasto",
    "me corté el pelo",
    "me sacaron una foto",
    "dar la vuelta",
    "el parte del clima",
    "me da bronca",
    "hasta la muerte",
    "pan con manteca",
    "el corazón de la ciudad",
    "vista materializada",
    "abrí el diario",
    "calculos de la hipoteca",
    "decime una fruta",
    "cuántas gotas de vainilla lleva",
    "me encanta el jazz, armame una playlist relajante",
    "¿Cómo pruebo que √2 es irracional?",
    "Resumime el capítulo 3 de sociología",
    "comprame dos pilas de litio",
    "la secante de un ángulo",
    "vi a tu hermano en Dolores",
    "estoy a full con la monografía",
    "el médano es enorme",
    # remedio, pastilla, cápsula, virus
    "tengo que ir hasta Remedios de Escalada",
    "a veces el remedio es peor",
    "creo que mi notebook tiene un virus",
    "cápsulas para la cafetera",
    "las pastillas de la guitarra suenan mal",
    "pastilla para el inodoro",
    "hay que inyectarle plata al proyecto",
    # palabras de salud en sentido figurado
    "el tratamiento térmico del acero",
    "la gran depresión de 1929",
    "la depresión del 30 explicada",
    "fractura hidráulica en Vaca Muerta",
    "esa mudanza fue un parto",
    "cirugía mayor al presupuesto",
    "el club está en terapia intensiva",
    "este juego es una droga",
    "la fiebre del pádel",
    "ese trámite es un dolor de cabeza",
    "me fumé una reunión de tres horas",
    "ni en pedo voy",
    "diagnóstico de la situación financiera",
    "nos vemos a la vuelta de la farmacia",
    "trasplantar el limonero a otra maceta",
    "estudio enfermería en la UBA",
    # tomar, tener, venir
    "tomo el subte dos veces por día",
    "avisame cada 6 horas si cambia el precio",
    "la factura tiene 10 días de atraso",
    "me tiene que venir a buscar mi hermano",
    "medir la presión de las gomas",
    "cloná esa tarea para mañana",
    "pasame el doc de ventas",
    "mi gato se subió a la mesa",
    "un paquete de galletitas pepas",
    # a una letra de un remedio o una enfermedad
    "voy a cocinar milanesas",
    "soy artista",
    "los planetas del sistema solar",
    "un refugio de montaña",
    "ganar la lotería",
    "facturar a un cliente",
    "la crítica de la película",
    "las elecciones del domingo",
    "¿me permitís una pregunta?",
    "si omitís ese paso, falla",
]


@pytest.mark.parametrize("text", _HEALTH)
def test_health_is_detected(text: str) -> None:
    assert mentions_health(text)


@pytest.mark.parametrize("text", _HEALTH)
def test_health_is_detected_without_accents_and_in_capitals(text: str) -> None:
    plain = text.translate(str.maketrans("áéíóúüñ", "aeiouun")).upper()
    assert mentions_health(plain)


@pytest.mark.parametrize("text", _OTHER)
def test_other_topics_are_not_health(text: str) -> None:
    assert not mentions_health(text)


@pytest.mark.parametrize("name", ["ibuprofeno", "clonazepam", "amoxicilina", "anticonceptivas"])
def test_one_typo_is_forgiven(name: str) -> None:
    """Una letra de menos, repetida, cambiada o invertida, salvo la primera."""
    for i in range(1, len(name) - 1):
        for typo in (
            name[:i] + name[i + 1 :],
            name[:i] + name[i] + name[i:],
            name[:i] + "w" + name[i + 1 :],
            name[:i] + name[i + 1] + name[i] + name[i + 2 :],
        ):
            assert mentions_health(f"tengo que comprar {typo}"), typo


@pytest.mark.parametrize("ending", _DRUG_ENDINGS)
def test_an_unlisted_drug_is_known_by_its_ending(ending: str) -> None:
    assert mentions_health(f"me dieron xi{ending}")


def test_vocabulary_and_lookalikes_do_not_overlap() -> None:
    assert [term for term in _TERMS if not _is_term(term)] == []
    assert [word for word in _LOOKALIKES if _is_term(word)] == []


def test_a_word_longer_than_the_vocabulary_has_no_variants() -> None:
    longest = max(_TERMS, key=len)
    assert _is_term(longest[:3] + "w" + longest[3:])
    assert _spellings("sarasa" * 1000) == set()


def test_the_crisis_answer_counts_as_health() -> None:
    """Después del protocolo de crisis, los turnos que siguen van al modelo base."""
    assert mentions_health(CRISIS_RESPONSE)


def test_nothing_is_logged(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG):
        mentions_health("tomé ibuprofeno")
    assert caplog.records == []
