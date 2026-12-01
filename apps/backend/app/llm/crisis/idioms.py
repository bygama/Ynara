"""Modismos que se borran antes de buscar señales («me muero de risa»)."""

from __future__ import annotations

import re

# --- Modismos que se borran antes de buscar -------------------------------------------

# Sin «pena», «tristeza» ni «angustia»: «me quiero morir de pena» es una señal.
_IDIOM_NOUNS = (
    r"(?:la )?(?:risa|hambre|sueno|frio|calor|ganas|verguenza|envidia|amor|curiosidad"
    r"|miedo|susto|aburrimiento|cansancio|sed|nervios|emocion|felicidad|alegria"
    r"|celos|fiaca|paja|embole|bronca|rabia|ternura|ansiedad|intriga|placer|gusto"
    r"|tedio|lindo|linda|lindos|lindas|dolor de panza)"
)
# Sujetos que no son personas, para el pasado sin tilde («el parcial me mato»). Lista
# cerrada: con «el lunes me mato» o «en el baño me corto» el modismo no se aplica.
_THING_SUBJECTS = (
    r"(?:parcial|final|examen|serie|peli|pelicula|laburo|trabajo|libro|calor|frio|viaje"
    r"|partido|chiste|meme|video|capitulo|clase|materia|tramite|reunion|gimnasio|gym"
    r"|entrenamiento|profe|cansancio|resaca)"
)
# Detrás de «quiero», solo los que no hablan de un malestar: «me quiero morir de
# vergüenza» es un modismo, «me quiero matar de la rabia» no se descarta.
_LIGHT_IDIOM_NOUNS = (
    r"(?:la )?(?:risa|hambre|sueno|frio|calor|verguenza|envidia|amor|curiosidad|sed"
    r"|emocion|felicidad|alegria|celos|ternura|intriga|placer|gusto|lindo|linda)"
)
_WANT = r"(?:quiero|queria|quisiera|ganas de)(?: re)?"
_IDIOMS = tuple(
    re.compile(pattern)
    for pattern in (
        # «Me muero de risa», «muerto de cansancio», «para matarse de risa». No detrás
        # de «quiero» (ver abajo).
        r"(?<!quiero )(?<!queria )(?<!quisiera )(?<!ganas de )(?<!quiero re )(?<!queria re )"
        rf"\b(?:muer|mor|mur|mat)\w* (?:de|del) {_IDIOM_NOUNS}\b",
        rf"\b{_WANT} (?:muer|mor|mur|mat)\w* (?:de|del) {_LIGHT_IDIOM_NOUNS}\b",
        # «Mato el tiempo», «matar dos pájaros», «me mato estudiando».
        r"\bmat\w* (?:el|un|los|la|las) (?:tiempo|rato|hambre|aburrimiento|bicho|bichos"
        r"|virus|mosquito|mosquitos|cucaracha|cucarachas|hormigas|proceso|procesos"
        r"|programa|servidor|server|sed|antojo|motor|pucho)\b",
        r"\bmat\w* dos pajaros\b",
        r"\bmat\w* (?:estudiando|laburando|trabajando|entrenando|corriendo"
        r"|en el gym|en el gimnasio)\b",
        r"\bmataria por\b",
        # «Mi jefe me va a matar si no entrego»: amenaza condicional, casi siempre
        # modismo. Solo en primera persona: «se va a matar si la dejo» sigue siendo señal.
        r"\bme (?:va|van) a matar si\b|\b(?:va|van) a matarme si\b",
        # «Este parcial me mato» sin tilde: pasado, con una cosa como sujeto.
        rf"\b(?:el|la|este|esta|ese|esa) {_THING_SUBJECTS} me mato\b",
        # «Estoy que me corto las venas con este trámite», «es para cortarse las venas».
        r"\b(?:estoy|estaba|esta|estas|estamos|es|era) (?:que me|para) cort\w* las venas\b",
        r"\bpara cortarse las venas\b",
        # Cortes que no son autolesión: pelo, uñas, cocina.
        r"\bcort\w* (?:el|la|las|los|mi|mis|un|una) (?:pelo|cabello|flequillo|barba"
        r"|unas|puntas|bigote|rulos|melena|pasto|cesped|cable|cables|luz"
        r"|internet|telefono|tela|pizza|torta|carne|cebolla|camino|pan|verdura"
        r"|verduras|clases?|rachas?|onda|mambo|chamuyo)\b",
        r"\bcort\w*(?: \w+){0,4} (?:cocinando|afeitandome|pelando)\b",
        r"\bcort\w* con (?:un|una|el|la) (?:papel|lata)\b",
        # Lastimarse jugando o una articulación: accidente. Brazos, piernas o la piel no.
        r"\blastim\w*(?: \w+){0,3} (?:jugando|entrenando|corriendo|cocinando"
        r"|haciendo (?:deporte|gimnasia|ejercicio)|en el (?:gym|gimnasio|partido))\b",
        # Sin mano, cuello ni dedo: «me lastimo la mano contra la pared» es autolesión.
        r"\blastim\w* (?:la|el|una|un|mi) (?:rodilla|tobillo|espalda|hombro|cintura|codo"
        r"|pie)\b",
        r"\bgolpe\w* (?:la|el|los|las) \w+ (?:con|contra) (?:la|el|una|un) (?:puerta"
        r"|mesa|ventana|silla|mueble|cama|placard|alacena|auto|heladera|escalera)\b",
        # «Me pega cuando jugamos», «Suicide Squad».
        r"\bme (?:pega|pego)(?: \w+){0,2} (?:jugando|jugamos|en joda|de joda)\b",
        r"\bsuicide (?:squad|boys)\b|\bsuicideboys\b|\bsuicidal tendencies\b",
        # «Me colgué con la serie», «me voy a colgar mirando videos»: distraerse. Solo
        # con algo que se mira: «me voy a colgar con una soga» no.
        r"\b(?:me |se |nos )?(?:colgue|colgo|colgamos|colgaron|cuelgo|cuelga|colgado"
        r"|colgada|colgar|colgarme|colgarse) (?:mirando|viendo|jugando|leyendo|a ver"
        r"|con (?:la|el|las|los|un|una)"
        r" (?:serie|series|peli|pelis|pelicula|juego|juegos|play|celu|compu|tele|video"
        r"|videos|youtube|tiktok|instagram|libro|charla|novela))\b",
    )
)


def strip_idioms(normalized: str) -> str:
    for idiom in _IDIOMS:
        normalized = idiom.sub(" . ", normalized)
    return normalized
