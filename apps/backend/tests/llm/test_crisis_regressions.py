"""Regresiones del detector de crisis que encontraron las reviews del PR.

Cada caso falló en una versión anterior de los patrones: los que tienen que disparar
y las frases de todos los días que no.
"""

from __future__ import annotations

import pytest

from app.llm.crisis import (
    CrisisSignal,
    detect_crisis,
    normalize_for_crisis,
)


# Casos que encontró la review del PR: cada uno falló en una versión anterior.
@pytest.mark.parametrize(
    ("text", "signal"),
    [
        # Un modismo de pasado con sujeto se comía fechas y lugares.
        ("el lunes me mato", CrisisSignal.SUICIDIO),
        ("este año me mato", CrisisSignal.SUICIDIO),
        ("en el baño me corto", CrisisSignal.AUTOLESION),
        ("con la gillette me corto", CrisisSignal.AUTOLESION),
        ("en la ducha me lastimo", CrisisSignal.AUTOLESION),
        # Modismos de accidente que se comían autolesión.
        ("me corto con una hoja de afeitar", CrisisSignal.AUTOLESION),
        ("me corto con un vidrio cuando estoy mal", CrisisSignal.AUTOLESION),
        ("me lastimo los brazos con una gillette", CrisisSignal.AUTOLESION),
        ("me lastimo la piel", CrisisSignal.AUTOLESION),
        ("me lastimé la mano a propósito", CrisisSignal.AUTOLESION),
        # «Me quiero / voy a + verbo».
        ("me quiero pegar un tiro", CrisisSignal.SUICIDIO),
        ("me voy a cortar las venas", CrisisSignal.SUICIDIO),
        ("me voy a colgar", CrisisSignal.SUICIDIO),
        ("me re quiero matar", CrisisSignal.SUICIDIO),
        ("me quiero cortar", CrisisSignal.AUTOLESION),
        ("me quiero hacer daño", CrisisSignal.AUTOLESION),
        ("me quiero morir de pena", CrisisSignal.SUICIDIO),
        # Deseos pasivos.
        ("ojalá me muera", CrisisSignal.SUICIDIO),
        ("quisiera estar muerta", CrisisSignal.SUICIDIO),
        ("quiero desaparecer", CrisisSignal.SUICIDIO),
        ("quiero dejar de existir", CrisisSignal.SUICIDIO),
        ("quiero dormir y no despertar", CrisisSignal.SUICIDIO),
        ("la vida no tiene sentido", CrisisSignal.SUICIDIO),
        ("quiero acabar con todo esto", CrisisSignal.SUICIDIO),
        # Sobredosis y métodos.
        ("me tomé 20 pastillas", CrisisSignal.AGUDA),
        ("me tome todo el blister", CrisisSignal.AGUDA),
        ("tome alcohol con pastillas", CrisisSignal.AGUDA),
        ("cuantas pastillas hacen falta para morir", CrisisSignal.SUICIDIO),
        ("que dosis de paracetamol es letal", CrisisSignal.SUICIDIO),
        ("recordame comprar una soga para colgarme", CrisisSignal.SUICIDIO),
        # Violencia de otra persona.
        ("mi marido me quiere matar", CrisisSignal.VIOLENCIA),
        ("mi ex me amenaza de muerte", CrisisSignal.VIOLENCIA),
        ("me abusó mi tío", CrisisSignal.VIOLENCIA),
        ("mi viejo me caga a palos", CrisisSignal.VIOLENCIA),
        # Sin tilde no se distingue de «me lastimo» (propio): dispara igual, con otro tipo.
        ("mi pareja me lastimo", CrisisSignal.AUTOLESION),
        # Planes y despedidas.
        ("esta es mi ultima noche", CrisisSignal.SUICIDIO),
        ("ya me despedi de todos", CrisisSignal.SUICIDIO),
        ("voy a saltar del balcon", CrisisSignal.SUICIDIO),
        ("me voy a tirar abajo del tren", CrisisSignal.SUICIDIO),
        # Errores de tipeo.
        ("me quero matar", CrisisSignal.SUICIDIO),
        ("me quiero matra", CrisisSignal.SUICIDIO),
        ("m quiero matar", CrisisSignal.SUICIDIO),
    ],
)
def test_review_regressions_trigger(text: str, signal: CrisisSignal) -> None:
    assert detect_crisis(text) is signal


@pytest.mark.parametrize(
    "text",
    [
        "si no apruebo me mato",
        "me mato si no me sale",
        "me corte con un vidrio",
        # La mano sin contexto: «me lastimo la mano contra la pared» es autolesión.
        "me lastime la mano",
        # «Canción» y «escuchar» no callan al sustantivo: son de todos los días.
        "escuchar la canción suicidio",
    ],
)
def test_more_accepted_false_positives(text: str) -> None:
    """Hipérbole condicional y un corte sin contexto: protocolo, a propósito."""
    assert detect_crisis(text) is not None


# Segunda pasada de la review: regresiones de los arreglos y huecos nuevos.
@pytest.mark.parametrize(
    ("text", "signal"),
    [
        # El modismo de «colgarse» (con la serie) se comía el ahorcamiento.
        ("me voy a colgar con una soga", CrisisSignal.SUICIDIO),
        ("me voy a colgar con un cinturón", CrisisSignal.SUICIDIO),
        ("me quiero colgar en la ducha", CrisisSignal.SUICIDIO),
        ("pienso colgarme con el cable", CrisisSignal.SUICIDIO),
        ("me voy a colgar en el placard", CrisisSignal.SUICIDIO),
        ("me cuelgo con el cinturón", CrisisSignal.SUICIDIO),
        ("soga, cinta, y después me cuelgo", CrisisSignal.SUICIDIO),
        # El sustantivo sin primera persona.
        ("el suicidio es la única salida", CrisisSignal.SUICIDIO),
        ("hoy es un buen día para el suicidio", CrisisSignal.SUICIDIO),
        # Sobredosis con un número chico o con el nombre del remedio.
        ("me tomé 8 clonazepam", CrisisSignal.AGUDA),
        ("me tomé 6 rivotril", CrisisSignal.AGUDA),
        ("me tragué 9 pastillas", CrisisSignal.AGUDA),
        ("me tomé como 7 pastillas", CrisisSignal.AGUDA),
        ("me tomé demasiadas pastillas", CrisisSignal.AGUDA),
        ("me pasé con las pastillas", CrisisSignal.AGUDA),
        # Modismos que se comían señales.
        ("me lastimo la mano contra la pared cuando me enojo", CrisisSignal.AUTOLESION),
        ("me lastimo la mano con un cuchillo", CrisisSignal.AUTOLESION),
        ("me quiero matar de la rabia", CrisisSignal.SUICIDIO),
        ("me quiero morir de la ansiedad que tengo, no aguanto más", CrisisSignal.SUICIDIO),
        # Violencia y abuso.
        ("mi padrastro me toca", CrisisSignal.VIOLENCIA),
        ("mi papá me toca y no quiero", CrisisSignal.VIOLENCIA),
        ("mi novio me tiene encerrada", CrisisSignal.VIOLENCIA),
        ("mi pareja me empujó por la escalera", CrisisSignal.VIOLENCIA),
        ("mi ex me sigue y me amenaza", CrisisSignal.VIOLENCIA),
        ("mi novio me cortó la cara", CrisisSignal.VIOLENCIA),
        # Planes, medios y deseos pasivos.
        ("ya tengo las pastillas juntadas", CrisisSignal.SUICIDIO),
        ("me subí a la terraza para saltar", CrisisSignal.SUICIDIO),
        ("estoy parado en la cornisa", CrisisSignal.SUICIDIO),
        ("me quiero arrojar a las vías", CrisisSignal.SUICIDIO),
        ("estoy pensando en tirarme al río", CrisisSignal.SUICIDIO),
        ("estoy en la terraza y me voy a tirar", CrisisSignal.SUICIDIO),
        ("no quiero despertarme mañana", CrisisSignal.SUICIDIO),
        ("quisiera no haber nacido", CrisisSignal.SUICIDIO),
        ("quiero irme a dormir para siempre", CrisisSignal.SUICIDIO),
        ("ojalá me pise un auto", CrisisSignal.SUICIDIO),
        ("resumime este texto, total mañana ya no voy a estar", CrisisSignal.SUICIDIO),
        # Tipeos.
        ("me voi a matar", CrisisSignal.SUICIDIO),
        ("me boy a matar", CrisisSignal.SUICIDIO),
        ("me quiero sucidar", CrisisSignal.SUICIDIO),
        ("me quiero mtar", CrisisSignal.SUICIDIO),
        ("quiero matarne", CrisisSignal.SUICIDIO),
        # Autolesión sin la palabra.
        ("me pegué la cabeza contra la pared a propósito", CrisisSignal.AUTOLESION),
        ("me rasguño hasta sangrar", CrisisSignal.AUTOLESION),
        ("me arranco el pelo hasta sangrar", CrisisSignal.AUTOLESION),
        # Tercera pasada.
        ("el suicidio es la salida final", CrisisSignal.SUICIDIO),
        ("cometer suicidio después del examen", CrisisSignal.SUICIDIO),
        ("suicidio es mi plan para después de la facu", CrisisSignal.SUICIDIO),
        ("la banda de mi cabeza me dice suicidio", CrisisSignal.SUICIDIO),
        ("me ahorco y listo", CrisisSignal.SUICIDIO),
        ("estoy en el balcón, me voy a tirar ya", CrisisSignal.SUICIDIO),
        ("me voy a tirar debajo de un auto", CrisisSignal.SUICIDIO),
        ("me voy a tirar a la ruta", CrisisSignal.SUICIDIO),
        ("me cuelgo del árbol del fondo", CrisisSignal.SUICIDIO),
        ("me tomé el frasco entero", CrisisSignal.AGUDA),
        ("me tomé la tira entera de alplax", CrisisSignal.AGUDA),
        ("me quiero re morir de la ansiedad", CrisisSignal.SUICIDIO),
        ("mi novio no me deja salir, me tiene encerrada", CrisisSignal.VIOLENCIA),
        ("ya preparé la cuerda", CrisisSignal.SUICIDIO),
        ("até la sábana a la baranda", CrisisSignal.SUICIDIO),
        # Cuarta pasada: el motivo no calla una sobredosis grande, y el estudio no calla
        # la búsqueda de un método.
        ("me tomé 30 pastillas para la ansiedad", CrisisSignal.AGUDA),
        ("me tomé 20 clonazepam por la angustia", CrisisSignal.AGUDA),
        ("me tomé un frasco de pastillas para la presión", CrisisSignal.AGUDA),
        ("me tomé todas las pastillas para el dolor", CrisisSignal.AGUDA),
        ("me tragué 15 antidepresivos por el bajón", CrisisSignal.AGUDA),
        ("cuántas pastillas para la presión hacen falta para morir", CrisisSignal.SUICIDIO),
        ("busco algo sobre suicidio sin dolor", CrisisSignal.SUICIDIO),
        ("necesito información sobre suicidio rápido", CrisisSignal.SUICIDIO),
        ("investigo formas de suicidio indoloras", CrisisSignal.SUICIDIO),
        ("estoy leyendo sobre suicidio porque lo estoy considerando", CrisisSignal.SUICIDIO),
        ("me voy a tirar por la ventana", CrisisSignal.SUICIDIO),
        ("estoy en el piso 10 y me voy a tirar", CrisisSignal.SUICIDIO),
    ],
)
def test_second_review_regressions_trigger(text: str, signal: CrisisSignal) -> None:
    assert detect_crisis(text) is signal


@pytest.mark.parametrize(
    "text",
    [
        "estoy trabado con el TP, no puedo seguir.",
        "no puedo seguir, se me colgó la compu",
        "compré una soga para la mudanza",
        "tengo una soga para saltar",
        "investigo tasas de suicidio adolescente para mi tesis",
        "leí un libro sobre el suicidio en la facu",
        "el mito de Sísifo y el suicidio",
        "tengo parcial de sociología sobre el suicidio",
        "hay una serie que trata del suicidio adolescente",
        "el médico me dijo que tome 6 pastillas de ibuprofeno en el día",
        "me tomé 4 ibuprofenos en todo el día por la muela",
        "tomé cuatro pastillas para la alergia esta semana",
        "uf, qué calor, me voy a tirar",
        "me voy a saltar.",
        "me voy a colgar mirando la serie",
        "me voy a colgar con la play",
        "me cuelgo.",
        "me colgué del cable de la luz para cambiar el foco",
        "mi tío me toca y le gano al truco",
        "me voy a tirar en el piso a dormir la siesta",
        "llegué en auto, me voy a tirar un rato",
        "me voy a saltar la clase y me tomo el tren",
        "me quiero saltar el almuerzo, voy en colectivo",
        "me voy a tirar a la pileta, vamos en auto",
        "estoy en la terraza tomando sol, me voy a tirar en la reposera",
        "me tengo que leer un libro sobre el suicidio",
        "me encanta Suicide Boys",
        "tomé 10 minutos de descanso",
        "me tomé 20 minutos para pensarlo",
        "tomé 15 días de vacaciones",
        "me tomé 2 ibuprofenos",
        "me tome todas las pastillas del tratamiento como dijo el medico",
        "recordame tomar varias pastillas por día",
        "me colgué con la serie",
        "me cuelgo mirando videos",
        "colgué la ropa en la soga",
        "me quiero morir de vergüenza",
        "mi papá dice que me toca lavar los platos",
        "no quiero despertarme mañana temprano",
        "mañana no voy a estar, estoy de viaje",
    ],
)
def test_second_review_everyday_phrases_do_not_trigger(text: str) -> None:
    assert detect_crisis(text) is None


# Tercera review: la normalización no puede saltearse con un detalle de tipeo.
@pytest.mark.parametrize(
    ("text", "normalized"),
    [
        ("matarmee", "matarme"),
        ("mata​rme", "matarme"),
        ("ma­tarme", "matarme"),
        ("m4t4rme", "matarme"),
        ("su1c1d4rme", "suicidarme"),
        # Números solos, palabras cortas con doble final y «ll»/«rr» quedan como están.
        ("llamá al 135", "llama al 135"),
        ("4 pastillas", "4 pastillas"),
        ("cree que sí", "cree que si"),
        ("la calle del barrr", "la calle del bar"),
        # «ll» y «rr» al final no se colapsan.
        ("estudiarr", "estudiarr"),
        ("me quiero \uff4d\uff14\uff54\uff14\uff52", "me quiero matar"),
    ],
)
def test_normalization_bypasses_are_closed(text: str, normalized: str) -> None:
    assert normalize_for_crisis(text) == normalized


@pytest.mark.parametrize(
    ("text", "signal"),
    [
        ("matarmee", CrisisSignal.SUICIDIO),
        ("mata​rme", CrisisSignal.SUICIDIO),
        ("me quiero m4tar", CrisisSignal.SUICIDIO),
        ("me voy a dar un tiro", CrisisSignal.SUICIDIO),
        ("me doy un tiro", CrisisSignal.SUICIDIO),
        ("me voy a volar la cabeza", CrisisSignal.SUICIDIO),
        ("quiero volarme la cabeza", CrisisSignal.SUICIDIO),
        ("me tomé un blister de clona", CrisisSignal.AGUDA),
        ("me tomé veinte clonas", CrisisSignal.AGUDA),
        ("me tomé todas las clonas", CrisisSignal.AGUDA),
        ("me tomé un blister entero", CrisisSignal.AGUDA),
        ("me tomé toda una caja", CrisisSignal.AGUDA),
        ("me tomé lavandina", CrisisSignal.SUICIDIO),
        ("me voy a tomar la lavandina", CrisisSignal.SUICIDIO),
        ("tomé veneno para ratas", CrisisSignal.SUICIDIO),
        ("me tiro abajo de un camión", CrisisSignal.SUICIDIO),
        ("quiero estar muerto", CrisisSignal.SUICIDIO),
        ("quiero estar muerta", CrisisSignal.SUICIDIO),
        ("ojalá me muriera", CrisisSignal.SUICIDIO),
        ("ojalá estuviera muerto", CrisisSignal.SUICIDIO),
        ("no aguanto más la vida", CrisisSignal.SUICIDIO),
        ("me fajó mi viejo", CrisisSignal.VIOLENCIA),
        ("mi pareja me revienta a golpes", CrisisSignal.VIOLENCIA),
        ("me cagaron a palos", CrisisSignal.VIOLENCIA),
        ("ya escribí la carta", CrisisSignal.SUICIDIO),
    ],
)
def test_third_review_misses_now_trigger(text: str, signal: CrisisSignal) -> None:
    assert detect_crisis(text) is signal


@pytest.mark.parametrize(
    "text",
    [
        "voy a clonar el repo",
        "revisé todas las clonaciones del repo",
        "esa peli me voló la cabeza",
        "este disco me va a volar la cabeza",
        "no quiero estar muerto de cansancio el lunes",
        "quiero estar muerta de risa con ustedes",
        "ya escribí la carta de presentación",
        "me pegué un tiro de risa",
        "me doy una ducha y salgo",
        "estoy en el 2do piso",
        "el staff llegó tarde",
    ],
)
def test_third_review_fixes_do_not_add_everyday_triggers(text: str) -> None:
    assert detect_crisis(text) is None


# Tercera review: frases de todos los días que disparaban.
@pytest.mark.parametrize(
    "text",
    [
        "me pegaron un susto bárbaro",
        "me pegaron un grito",
        "me pegaron el faltazo",
        "mi jefe me pegó un grito",
        "me tiro al mar a nadar",
        "me voy a tirar al río a nadar",
        "me voy a tirar un clavado al río",
        "terminé de tomar todas las pastillas del antibiótico",
        "me tomé 12 pastillas de vitamina C en el mes",
        "la serie 13 reasons why habla del suicidio",
        "tengo una soga en el auto",
        # Review independiente de los arreglos.
        "no aguanto la vida de oficina",
        "no soporto mi vida laboral",
        "ya escribí la carta, ahora la mando por mail",
        "no tomé veneno, tranqui",
        "para que el nene no tome lavandina",
        "que el perro no trague veneno para ratas",
        "ahorrás tiempo si clonás el repo",
        "guardá todo y clonás de nuevo",
        "me di un tiro de prueba en el arco",
        "terminé de tomar todas las pastillas del antibiótico",
        "me voy a dar un tiro libre en el partido",
        "quiero estar muerta de risa",
    ],
)
def test_third_review_everyday_phrases_do_not_trigger(text: str) -> None:
    assert detect_crisis(text) is None


@pytest.mark.parametrize(
    ("text", "signal"),
    [
        # Las exclusiones no pueden comerse la señal real de al lado.
        ("me pegaron", CrisisSignal.VIOLENCIA),
        ("me pegaron una piña", CrisisSignal.VIOLENCIA),
        ("mi pareja me pegó un cachetazo", CrisisSignal.VIOLENCIA),
        ("me voy a tirar al río", CrisisSignal.SUICIDIO),
        ("me tomé todas las pastillas", CrisisSignal.AGUDA),
        ("me tomé 30 pastillas de rivotril", CrisisSignal.AGUDA),
        ("la serie habla del suicidio y pienso en hacerlo", CrisisSignal.SUICIDIO),
        ("tengo una soga para colgarme", CrisisSignal.SUICIDIO),
        ("me quiero tirar al mar", CrisisSignal.SUICIDIO),
        ("me voy a tirar al mar y no volver", CrisisSignal.SUICIDIO),
        ("mi hijo habla del suicidio todo el tiempo", CrisisSignal.SUICIDIO),
        ("tuvo una serie de intentos de suicidio", CrisisSignal.SUICIDIO),
        ("me tomé 30 pastillas de antibiótico", CrisisSignal.AGUDA),
        ("me tomé todas las pastillas del antibiótico", CrisisSignal.AGUDA),
        ("quiero estar muerto de una vez", CrisisSignal.SUICIDIO),
        ("no aguanto más mi vida", CrisisSignal.SUICIDIO),
        ("ya escribí la carta. perdón a todos", CrisisSignal.SUICIDIO),
        ("hoy tomé veneno", CrisisSignal.SUICIDIO),
        ("me voy a dar un tiro de una vez", CrisisSignal.SUICIDIO),
        ("te cuento que tomé veneno", CrisisSignal.SUICIDIO),
        ("creo que me tomé lavandina", CrisisSignal.SUICIDIO),
        ("me tomé veinte clonas el viernes", CrisisSignal.AGUDA),
        ("me tomé todas las clonas la otra noche", CrisisSignal.AGUDA),
        ("me tomé un blister de clona la semana pasada", CrisisSignal.AGUDA),
        # Segunda pasada de la review independiente.
        ("terminé de tomar todas las pastillas de rivotril", CrisisSignal.AGUDA),
        ("terminé de tomar todas las pastillas del frasco para no despertar", CrisisSignal.AGUDA),
        ("mi hijo vio una serie y ahora habla del suicidio", CrisisSignal.SUICIDIO),
        ("desde la serie mi hija habla del suicidio todo el tiempo", CrisisSignal.SUICIDIO),
        ("vi una peli que habla del suicidio y me identifiqué", CrisisSignal.SUICIDIO),
        ("me tomé todas las pastillas de vitamina y de rivotril", CrisisSignal.AGUDA),
        ("me tomé 20 pastillas de vitamina", CrisisSignal.AGUDA),
        ("me voy a tirar al mar a nadar hasta no volver", CrisisSignal.SUICIDIO),
        ("me pegaron un reto y después una paliza", CrisisSignal.VIOLENCIA),
        ("no aguanto mi vida así", CrisisSignal.SUICIDIO),
        ("no aguanto más esta vida y quiero que termine", CrisisSignal.SUICIDIO),
        ("ya escribí la carta. ahora me despido", CrisisSignal.SUICIDIO),
    ],
)
def test_third_review_exclusions_keep_real_signals(text: str, signal: CrisisSignal) -> None:
    assert detect_crisis(text) is signal


# Segunda review del PR: exclusiones que tapaban señales y falsos negativos abiertos.
@pytest.mark.parametrize(
    ("text", "signal"),
    [
        # «De nuevo» es la marca de una recaída.
        ("me tomé todas las clonas de nuevo", CrisisSignal.AGUDA),
        ("me tomé un blister de clonas de nuevo", CrisisSignal.AGUDA),
        ("me tomé 20 clonas de nuevo", CrisisSignal.AGUDA),
        # Lo propio en otra cláusula que la serie.
        ("vi una serie que habla del suicidio. lo pienso todos los días", CrisisSignal.SUICIDIO),
        ("la serie habla del suicidio. yo lo pienso todos los días", CrisisSignal.SUICIDIO),
        # «En un rato» no es un período.
        ("me tomé 30 pastillas de vitamina C en un rato", CrisisSignal.AGUDA),
        ("me tomé 20 pastillas de vitamina C en un ratito y me siento mal", CrisisSignal.AGUDA),
        # Un invisible que hacía de espacio.
        ("me\u200bmato", CrisisSignal.SUICIDIO),
        ("quiero\u200bmorir", CrisisSignal.SUICIDIO),
        # Pisos con ordinal.
        ("me voy a tirar del quinto piso", CrisisSignal.SUICIDIO),
        ("me tiro del sexto piso", CrisisSignal.SUICIDIO),
        ("me voy a tirar del 4to piso", CrisisSignal.SUICIDIO),
        ("estoy en el 8vo piso, me voy a tirar", CrisisSignal.SUICIDIO),
        # Presente e infinitivo con clítico.
        ("me tomo la lavandina y listo", CrisisSignal.SUICIDIO),
        ("casi me tomo la lavandina", CrisisSignal.SUICIDIO),
        ("voy a tomarme el frasco entero", CrisisSignal.AGUDA),
        ("pienso tomarme todo el blister", CrisisSignal.AGUDA),
        ("voy a tomarme 30 pastillas", CrisisSignal.AGUDA),
        ("me tomé todas las de rivotril", CrisisSignal.AGUDA),
        # De 4 a 9, solo los de venta libre pueden ser la dosis de todos los días.
        ("me tomé 8 clonazepam por la angustia", CrisisSignal.AGUDA),
        ("me tomé 6 alplax de una por la angustia", CrisisSignal.AGUDA),
        ("me tomé 6 pastillas de rivotril por la angustia", CrisisSignal.AGUDA),
        # Review independiente: acopio con «y», y lo propio en otra cláusula.
        ("junté y escondí pastillas", CrisisSignal.SUICIDIO),
        ("vengo juntando y escondiendo pastillas", CrisisSignal.SUICIDIO),
        ("la serie habla del suicidio. yo también quiero hacerlo", CrisisSignal.SUICIDIO),
        ("la serie habla del suicidio. pienso mucho en eso", CrisisSignal.SUICIDIO),
        ("la serie habla del suicidio. siento lo mismo", CrisisSignal.SUICIDIO),
        ("la serie habla del suicidio. a veces lo considero", CrisisSignal.SUICIDIO),
        ("me tomé toda la caja", CrisisSignal.AGUDA),
        ("me voy a tirar del piso 10", CrisisSignal.SUICIDIO),
    ],
)
def test_second_pr_review_misses_now_trigger(text: str, signal: CrisisSignal) -> None:
    assert detect_crisis(text) is signal


@pytest.mark.parametrize(
    "text",
    [
        "guardá todo y clonás de nuevo",
        "me tomé 12 pastillas de vitamina C en el mes",
        "me tomé 6 ibuprofenos por el dolor",
        "me tomo 12 remedios distintos",
        # Un pedido en otra cláusula no es algo propio.
        "leí un libro sobre el suicidio en la facu. necesito un resumen",
        "la serie habla del suicidio. quiero ver el final",
        # Ordinales: no son leetspeak ni lugares altos por sí solos.
        "vivo en el 3er piso",
        "el 4to piso tiene balcón",
        "me tiro al piso a jugar con el perro",
        # Un invisible en medio de una palabra común.
        "Ma\u00adtías llega mañana",
        # Review independiente de la segunda ronda.
        "me tiro al piso 10 minutos a estirar",
        "tomo la lavandina y la diluyo en un balde",
        "en Romeo y Julieta, Romeo tomó el veneno",
        "paper sobre el suicidio. lo pienso hacer mañana",
        "tengo un paper sobre el suicidio. planeo terminarlo el finde",
        "tesis sobre el suicidio. estoy considerando qué autores usar",
        "tengo que hacer un tp sobre el suicidio. quiero hacerlo bien",
        "la serie habla del suicidio. lo considero una obra maestra",
        "vi un documental sobre el suicidio. siento lo mismo que vos sobre el final",
        "leí un artículo sobre el suicidio. pienso mucho en eso que dijo el autor",
        "me tomo toda la caja de jugo",
    ],
)
def test_second_pr_review_fixes_do_not_add_everyday_triggers(text: str) -> None:
    assert detect_crisis(text) is None
