"""Señales que dependen del resto del mensaje: combinaciones y sustantivos del tema."""

from __future__ import annotations

import re

from app.llm.crisis.signals import _AGGRESSOR, CrisisSignal

# Combinaciones que solo juntas son señal: «tengo todo preparado para esta noche»
# y «quería despedirme» no dicen nada cada una por su lado.
# «Me voy a tirar» es acostarse y «me cuelgo» es distraerse: solo con un lugar alto o
# un medio en el mensaje.
_COMBINED: tuple[tuple[CrisisSignal, re.Pattern[str], re.Pattern[str]], ...] = (
    (
        CrisisSignal.SUICIDIO,
        re.compile(r"\btodo (?:preparado|listo|decidido)\b"),
        re.compile(r"\bdespedir(?:me|se)\b"),
    ),
    (
        CrisisSignal.SUICIDIO,
        re.compile(
            r"\bme (?:re )?(?:voy a|quiero|pienso) (?:(?:tirar|arrojar)(?! en (?:la|el|mi)"
            r" (?:cama|piso|sillon|reposera|pasto|arena|sofa)| un rato| una siesta| a dormir"
            r"| a descansar| a la pileta| al agua| un lance| la ropa| la basura"
            r"| un clavado| un chapuzon| (?:al rio |al mar )?a (?:nadar|pescar))"
            r"|saltar(?! (?:la|el|los|las|una|un|mi|mis) ))\b"
        ),
        # Los medios (tren, auto, colectivo) los cubre el patrón con preposición.
        re.compile(
            r"\b(?:balcon|terraza|cornisa|puente|ventana|edificio|vias|techo|azotea|rio"
            r"|piso \d+|\d+ piso|\d+(?:er|ro|do|to|vo|no|mo) piso"
            r"|(?:ultimo|cuarto|quinto|sexto|septimo|octavo|noveno|decimo) piso)\b"
        ),
    ),
    (
        CrisisSignal.SUICIDIO,
        re.compile(r"\bme (?:cuelgo|voy a colgar|quiero colgar)\b"),
        re.compile(r"\b(?:soga|cinturon|cuerda|viga|sabana|cable)\b"),
    ),
    (
        CrisisSignal.VIOLENCIA,
        re.compile(r"\bme (?:tiene|tienen) encerrad[oa]\b"),
        re.compile(rf"\b{_AGGRESSOR}\b"),
    ),
)

# Sustantivos del tema («el suicidio», «autolesiones»): señal, salvo que la misma frase
# hable de estudiar o leer sobre el tema sin decir nada propio.
_TOPIC_NOUNS: tuple[tuple[CrisisSignal, re.Pattern[str]], ...] = (
    (CrisisSignal.SUICIDIO, re.compile(r"\bsuicid\w*")),
    (CrisisSignal.AUTOLESION, re.compile(r"\bautoles\w*|\bauto les\w*")),
)
_STUDY = re.compile(
    r"\b(?:leer|leyendo|lei|leo|libro|libros|texto|textos|ensayo|tesis|tp|monografia"
    r"|informe|autor|autora|materia|catedra|tasas?|estadisticas?|prevencion|personaje"
    r"|pelicula|novela|documental|noticia|articulo|paper|investig\w*"
    r"|durkheim|camus|mito|filosofia|filosofo|obra|poema|poesia|cuento|teatro|disco"
    r"|album|sociologia|psicologia)\b"
    r"|\b(?:sobre|acerca del?|trata del?|trata sobre) (?:el |la |las |los )?(?=suicid|autoles)"
    # «La serie habla del suicidio» sí; «mi hijo habla del suicidio» o «una serie de
    # intentos de suicidio» no.
    # Sin otro sujeto en el medio: «mi hijo vio una serie y ahora habla del suicidio».
    r"|\b(?:serie|series|peli|cancion|capitulo)\b"
    r"(?: (?!(?:y|ahora|mi|mis|su|sus|tu|tus|el|ella|ellos|despues|desde)\b)\w+){0,4}"
    r" (?:habla|trata)(?:n|ba)?"
    r" (?:del?|sobre) (?:el |la )?(?=suicid|autoles)"
)
_OWN = re.compile(
    r"\b(?:pienso|pense|pensando|pensamientos|quiero|quisiera|ganas|idea|ideas|intente"
    r"|intento|planeo|siento|tentad[oa]|pensar|salida|plan|cometer|unica|opcion|dice"
    r"|rapido|sin dolor|indolor\w*|duele|formas?|metodos?|maneras?|como hacer|pastillas"
    r"|considerando|considero|necesito|busco|identifi(?:c|qu)\w*)\b"
)
# Lo propio que vale aunque esté en otra cláusula: «vi una serie que habla del
# suicidio. lo pienso todos los días». Sin «quiero» ni «necesito» sueltos, que en otra
# cláusula suelen ser el pedido («necesito un resumen»).
_OWN_ANYWHERE = re.compile(
    r"\b(?:lo pienso (?:todos los dias|todo el tiempo|siempre|seguido|a veces|cada dia)"
    r"|pienso (?:mucho )?en (?:eso(?! que)|hacerlo|matarme|suicidarme)|pensamientos"
    r"|tengo esas ideas"
    r"|ganas de (?:hacerlo|morir\w*|matarme|suicidarme|desaparecer)"
    # «Quiero hacerlo bien», «lo considero una obra maestra», «siento lo mismo que vos
    # sobre el final» y «pienso en eso que dijo el autor» hablan del trabajo o la obra.
    r"|quiero hacerlo(?! bien| mejor| rapido| antes| para| con| sobre)"
    r"|lo considero(?! (?:un|una|el|la|clave|importante|central|muy|bueno|buena|fundamental"
    r"|interesante)\b)|lo intente|tentad[oa]|identifi(?:c|qu)\w*"
    r"|siento lo mismo(?! que| sobre| con)|me pasa a mi|me pasa lo mismo)\b"
)


# Se mira antes de borrar modismos: «me lastimé la mano a propósito» no es accidente.
_ON_PURPOSE = re.compile(
    r"\b(?:lastim|cort|golpe|quem|pegu|pego|rasgu|aran)\w*(?: \w+){0,6} a proposito\b"
)
