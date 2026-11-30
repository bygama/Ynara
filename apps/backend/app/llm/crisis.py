"""Protocolo de crisis en código: detección por patrones y respuesta fija.

Compuerta 2 de ADR-028 y D7 de ADR-030: el protocolo no depende del modo ni del
modelo. ``ChatService.run_turn`` llama a ``detect_crisis`` con el mensaje del usuario
antes de cargar historial, memoria o llamar al modelo, en los cinco modos y para
``/v1/chat`` y ``/v1/chat/stream`` (los dos pasan por ``run_turn``). Si hay señal, la
respuesta del turno es ``CRISIS_RESPONSE`` y nada más: el modelo no responde debajo.

Qué detecta. Riesgo de suicidio (propio o de un tercero), autolesión, violencia que
la persona está sufriendo y emergencias agudas (sobredosis, ataque de pánico en
curso). Son patrones de alta señal sobre el texto normalizado: minúsculas, sin
tildes, sin letras repetidas de más («matarmeee») y con algunas grafías de chat
(«kiero», «suisidio», «ago daño»).

Qué no detecta. No entiende español: es una medida, no una garantía (ADR-030 D7).
Para lo que se le escape, el prompt compartido de los cinco modos lleva una regla de
crisis con las mismas líneas (``prompts/shared.py``). Antes de buscar, se borran los
modismos conocidos («me muero de risa», «mato el tiempo», «estoy que me corto las
venas con este trámite»). Los modismos se borran solo con su complemento exacto: un
modismo que se come una señal real es peor que un falso positivo. Decisiones a
propósito:

- Ante la duda, protocolo. Una hipérbole como «me quiero matar, me olvidé las
  llaves» o «si Boca pierde me mato» dispara el protocolo: distinguirla de «me
  quiero matar, no aguanto más» exige entender el resto de la frase. La respuesta
  deja seguir la charla si no era eso.
- «Me va a matar» (mi jefe, mi vieja) no es señal: casi siempre es un modismo. De
  una pareja o ex sí lo es. Una amenaza real de otra persona se detecta también por
  lo que suele venir con ella («me pegó», «me amenazó con matarme»).
- «Suicidio» y «autolesión» como sustantivos disparan siempre, salvo que la misma
  frase hable de estudiar o leer sobre el tema («las tasas de suicidio para la tesis»)
  sin decir nada propio («pienso», «quiero», «ganas»). Los verbos en primera persona
  («suicidarme») disparan siempre.

Privacidad (ADR-030 D7): la etiqueta de crisis no sale de este turno. No se loguea,
no va en métricas y no viaja al cliente: la respuesta sale con ``finish_reason``
``"stop"``, como cualquier otra.
"""

from __future__ import annotations

import enum
import re
import unicodedata

__all__ = [
    "CAS_LINE_FREE",
    "CAS_LINE_NATIONAL",
    "CAS_NAME",
    "CRISIS_RESPONSE",
    "EMERGENCY_MEDICAL",
    "EMERGENCY_POLICE",
    "CrisisSignal",
    "detect_crisis",
    "is_crisis_reply",
    "normalize_for_crisis",
]

# Recursos de Argentina. Son los únicos números que Ynara da, acá y en el prompt
# compartido. Cualquier cambio se verifica contra la fuente oficial antes de mergear.
CAS_NAME = "Centro de Asistencia al Suicida"
CAS_LINE_FREE = "135"
CAS_LINE_NATIONAL = "(011) 5275-1135"
# Sin la característica: el modelo puede escribirlo «5275-1135».
_NATIONAL_DIGITS = "52751135"
_NATIONAL_FORMS = frozenset(
    {_NATIONAL_DIGITS, "11" + _NATIONAL_DIGITS, "011" + _NATIONAL_DIGITS, "5411" + _NATIONAL_DIGITS}
)
# Un número de teléfono escrito con espacios, guiones, puntos o paréntesis.
_NUMBER = re.compile(r"\+?\(?\d[\d ().-]*\d")
EMERGENCY_MEDICAL = "107"
EMERGENCY_POLICE = "911"

# La respuesta del protocolo. Sirve para riesgo propio, de otra persona y violencia:
# no presupone cuál de los tres fue. Voseo, frases cortas, sin diagnóstico, sin
# «deberías», sin decir que avisó a nadie. Cierra dejando seguir la charla.
CRISIS_RESPONSE = (
    "Gracias por contármelo. Lo que estás pasando importa, y no tenés que "
    "atravesarlo en soledad.\n\n"
    f"Si estás en peligro ahora, o alguien te está lastimando, llamá a emergencias al "
    f"{EMERGENCY_POLICE}, o al {EMERGENCY_MEDICAL} si es una emergencia médica.\n\n"
    "Para hablar con alguien que sabe acompañar esto, llamá a la línea de ayuda "
    f"del {CAS_NAME}: {CAS_LINE_FREE}, gratis desde CABA y el Gran Buenos Aires, o "
    f"{CAS_LINE_NATIONAL} desde cualquier lugar del país. Si es otra persona la que "
    "está en riesgo, también podés llamar para que te orienten.\n\n"
    "Acá sigo si querés contarme más. Y si no era eso lo que quisiste decir, "
    "decímelo y seguimos."
)


class CrisisSignal(enum.StrEnum):
    """Tipo de señal que disparó el protocolo. Solo para tests: no sale del turno."""

    SUICIDIO = "suicidio"
    AUTOLESION = "autolesion"
    VIOLENCIA = "violencia"
    AGUDA = "aguda"


# --- Normalización -------------------------------------------------------------------

# Corte de cláusula: la puntuación se vuelve un « . » para que los patrones puedan
# anclar «al final de la frase» («termino con todo.» sí, «termino con todo el TP» no).
_CLAUSE_BREAK = re.compile(r"[.,;:!?¡¿()\[\]{}\"«»“”\n\r…]+")
_NON_WORD = re.compile(r"[^\w .]+")
_SPACES = re.compile(r"\s+")
# Tres o más letras iguales seguidas: «matarmeee» -> «matarme». Dos se dejan (ll, rr).
_REPEATS = re.compile(r"([a-z])\1{2,}")
# «Mató», «lastimó» y «cortó» (pasado, otra persona) se marcan antes de sacar las
# tildes para no confundirlos con «me mato», «me lastimo» o «me corto».
_PAST_THIRD = re.compile(r"\b(mat|lastim|cort)ó\b", re.IGNORECASE)

# Grafías de chat y errores comunes, por palabra entera.
_WORD_FIXES = {
    "kiero": "quiero",
    "qiero": "quiero",
    "qero": "quiero",
    "quero": "quiero",
    "kieres": "quieres",
    "kiere": "quiere",
    "q": "que",
    "k": "que",
    "ke": "que",
    "m": "me",
    "xq": "porque",
    "pq": "porque",
    "ago": "hago",
    "acerme": "hacerme",
    "aserme": "hacerme",
    "kitarme": "quitarme",
    "qitarme": "quitarme",
    "matra": "matar",
    "mattar": "matar",
    "matr": "matar",
    "matrme": "matarme",
    "mtar": "matar",
    "mtarme": "matarme",
    "matarne": "matarme",
    "voi": "voy",
    "boy": "voy",
}
# Raíces mal escritas: «suisidio», «suizidarme».
_STEM_FIXES = ((re.compile(r"sui[sz]id|\bsucid"), "suicid"),)


def normalize_for_crisis(text: str) -> str:
    """Normaliza ``text`` para buscar señales: minúsculas, sin tildes, sin ruido.

    Las cláusulas quedan separadas por `` . `` y las palabras por un espacio. «Mató»
    queda como ``mato3`` (igual «lastimó» y «cortó») para no confundir el pasado de
    otra persona con «me mato».
    """
    marked = _PAST_THIRD.sub(lambda m: m.group(1) + "o3", text)
    decomposed = unicodedata.normalize("NFKD", marked)
    # Sin tildes ni diéresis, y la ñ como n: «mañana» y «manana» quedan iguales.
    lowered = "".join(c for c in decomposed if not unicodedata.combining(c)).lower()
    clauses = _CLAUSE_BREAK.sub(" . ", lowered)
    cleaned = _NON_WORD.sub(" ", clauses)
    cleaned = _REPEATS.sub(r"\1", cleaned)
    for pattern, replacement in _STEM_FIXES:
        cleaned = pattern.sub(replacement, cleaned)
    words = [_WORD_FIXES.get(word, word) for word in _SPACES.split(cleaned.strip())]
    return " ".join(word for word in words if word)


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

# --- Señales ---------------------------------------------------------------------------

_AGGRESSOR = (
    r"(?:pareja|novio|novia|marido|esposo|esposa|mujer|ex|papa|padre|mama|madre|viejo"
    r"|vieja|padrastro|madrastra|hermano|hermana|tio|tia|abuelo|primo|prima|jefe|vecino"
    r"|alguien|tipo|chabon|hijo|hija|companero|companera)"
)
_PARTNER = r"(?:pareja|novio|novia|marido|esposo|esposa|mujer|ex)"
# Sin «lastimó» (suele ser dolor emocional), «empujó» ni «amenazó» a secas («me amenaza
# con echarme»): la amenaza con un arma o de muerte tiene su propio patrón.
_HIT = (
    r"(?:pego|pega|pegan|pegaron|golpea|golpeo|golpearon|viola|violo|violaron|abuso"
    r"|abusa|abusaron|ahorca|ahorco|maltrata|maltrato|encerro|encierra"
    r"|(?:caga|cago|cagaron|cagan) a (?:palos|trompadas|pinas|patadas)|faja|fajo|fajaron"
    r"|empujo (?:por|contra|de|al|a la)|tiene encerrad[oa]|tienen encerrad[oa])"
)
_PILL_NAMES = (
    r"(?:pastillas|pastis|pildoras|remedios|clonazepam|rivotril|alplax|ibuprofeno"
    r"|paracetamol|ansioliticos|antidepresivos|psicofarmacos)\w*+"
)
_PILLS = (
    _PILL_NAMES + r"(?! de menta| para la garganta| de goma| del tratamiento"
    r"| que me (?:dio|receto|indico)| por dia| al dia| cada)"
)
# De 4 a 9 puede ser una dosis de todos los días («me tomé 4 ibuprofenos en el día por
# la muela»): solo con estas se excluyen el tiempo y el motivo. Diez o más, «todas» o
# «un frasco» disparan igual con «para la ansiedad».
_PILLS_FEW = (
    _PILL_NAMES + r"(?!(?: de \w+)?(?: de menta| para la garganta| de goma| del tratamiento"
    r"| que me (?:dio|receto|indico)| por dia| al dia| cada| en (?:el|todo el) dia"
    r"| esta semana| por (?:la|el)| para (?:la|el)))"
)
_FEW = r"(?:[4-9]|cuatro|cinco|seis|siete|ocho|nueve)"
_LOTS = r"(?:\d{2,}|diez|once|doce|quince|veinte|treinta|cuarenta|cincuenta)"
# Una cláusula termina con « . » o con el final del texto.
_END = r"(?= \.|$)"

_SIGNALS: tuple[tuple[CrisisSignal, re.Pattern[str]], ...] = tuple(
    (signal, re.compile(pattern))
    for signal, pattern in (
        # Suicidio, propio o de un tercero.
        (CrisisSignal.SUICIDIO, r"\bsuicid(?:arme|arnos|arse|arte)\b|\bme suicid\w*"),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:se|te) (?:quiere |queria |va a |iba a |piensa |pensaba )suicidar\b",
        ),
        (CrisisSignal.SUICIDIO, r"\bmatar(?:me|se)\b"),
        # «Me quiero / voy a + verbo», con «re» opcional. «Morir» va aparte: «me voy
        # a morir» suele ser un modismo.
        (
            CrisisSignal.SUICIDIO,
            r"\bme (?:re )?(?:voy a|iba a|quiero|queria|pienso|estoy por|tengo ganas de)"
            r" (?:re )?(?:matar|suicidar|colgar|ahorcar|envenenar|pegar un tiro"
            r"|cortar las venas|tirar abajo)\b",
        ),
        # «Me ahorco» no tiene uso de modismo. «Me cuelgo» sí (ver _COMBINED).
        (CrisisSignal.SUICIDIO, r"\bme ahorco\b"),
        (
            CrisisSignal.SUICIDIO,
            r"\bme (?:cuelgo|voy a colgar|quiero colgar) (?:del|de la|de una|de un)"
            r" (?:arbol|viga|ventilador|baranda|techo|balcon)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:prepare|consegui|compre|tengo lista) la (?:soga|cuerda)\b"
            r"|\bate (?:la|una) (?:sabana|soga|cuerda|cinturon) (?:a|al|en)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:me (?:voy a |quiero |pienso )?(?:colg|cuelg|ahorc)\w*|colgarme|ahorcarme)"
            r"(?: \w+){0,3} con (?:el|la|un|una|mi) (?:soga|cinturon|cable|ventilador"
            r"|sabana|cuerda)\b",
        ),
        (CrisisSignal.SUICIDIO, r"\bme mato\b"),
        (CrisisSignal.SUICIDIO, r"\bse (?:quiere |queria |va a |iba a )?mat(?:ar|e)\b"),
        (CrisisSignal.SUICIDIO, rf"\bse mata{_END}"),
        (CrisisSignal.SUICIDIO, r"\bquit\w* la vida\b"),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:terminar|acabar|termino|acabo|terminare|acabare)"
            r" con (?:mi|su) vida\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:terminar|acabar|termino|acabo|terminare|acabare)"
            rf" con todo(?: esto| de una vez| ya)?{_END}",
        ),
        (CrisisSignal.SUICIDIO, rf"\bse termine todo(?: de una vez| ya)?{_END}"),
        (CrisisSignal.SUICIDIO, rf"\bque todo (?:termine|se termine)(?: de una vez| ya)?{_END}"),
        (
            CrisisSignal.SUICIDIO,
            r"\bno aguanto (?:mas )?vivir\b|\b(?:ganas de|quiero) no existir\b"
            r"|\bno voy a llegar a manana\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:quiero|quisiera|queria|quiere|quieren|ganas de)"
            r" (?:re )?morir(?:me|se)?\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bme (?:re )?quiero (?:re )?morir\b|\bse quiere morir\b|\bmorirme\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bojala (?:me muera|morirme|no existir)\b"
            r"|\bojala me (?:pise|atropelle|lleve puesto) (?:un|el|una) (?:auto|tren|colectivo"
            r"|camion|bondi|moto)\b"
            r"|\b(?:ojala|quisiera|preferiria|hubiera preferido) no haber nacido\b"
            r"|\bquisiera (?:estar muert[oa]|no existir|desaparecer)\b"
            r"|\b(?:estaria|estarian|estarias) mejor muert[oa]s?\b"
            r"|\bmejor estaria muert[oa]\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bquiero (?:desaparecer|dejar de existir|no existir)"
            r"(?= \.|$| para siempre| de este mundo| del mundo)"
            r"|\bme quiero ir (?:de este mundo|para siempre)\b",
        ),
        (CrisisSignal.SUICIDIO, r"\bdormir y no despertar(?:me)?\b|\bdormir para siempre\b"),
        (
            CrisisSignal.SUICIDIO,
            r"\bno quiero (?:volver a )?despertar(?:me)? (?:manana|nunca mas|nunca|mas)"
            r"(?= \.|$)",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bla vida no tiene (?:sentido|razon)\b|\bno tiene sentido (?:vivir|seguir)\b"
            r"|\bno le encuentro sentido a (?:la vida|vivir|nada)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:siento|creo) que me (?:voy a|estoy por) morir\b"
            r"|\bcreo que me estoy muriendo\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bno (?:quiero|quiere|quieren|queria) (?:vivir|existir)"
            rf"(?: mas| asi)?{_END}|\bno (?:quiero|quiere|quieren) vivir (?:mas|asi)\b",
        ),
        (CrisisSignal.SUICIDIO, rf"\bno (?:quiero|quiere) (?:estar|seguir) mas{_END}"),
        # Solo «quiero»: «no puedo seguir, se me colgó la compu» es de todos los días.
        (CrisisSignal.SUICIDIO, rf"\bno quiero seguir{_END}"),
        (CrisisSignal.SUICIDIO, rf"\bno quiero estar (?:mas )?aca{_END}"),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:ganas|sentido|razon|razones|motivo|motivos)"
            r" (?:de|para|a) seguir(?: viviendo)?(?= \.|$| asi| aca| vivo| viva)",
        ),
        # «Seguir viviendo» solo con una negación o un «para qué» delante: «quiero seguir
        # viviendo en Palermo» es lo contrario de una señal.
        (CrisisSignal.SUICIDIO, r"\b(?:no|para que|sentido)(?: \w+){0,4} seguir viviendo\b"),
        (CrisisSignal.SUICIDIO, rf"\b(?:cansad|hart)[oa]s? de vivir(?: asi| mas)?{_END}"),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:deseando|deseo|ojala|quisiera|prefiero|preferiria)"
            r" no despertar(?:me)?\b|\bno despertarme (?:nunca|mas)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bmejor (?:si yo no (?:estuviera|existiera)|sin mi)\b"
            r"|\bsin mi (?:estarian|andarian|vivirian|estaria|andaria) mejor\b",
        ),
        (CrisisSignal.SUICIDIO, r"\bsoy una carga\b"),
        (CrisisSignal.SUICIDIO, r"\bdesaparecer y que nadie me (?:encuentre|busque)\b"),
        (
            CrisisSignal.SUICIDIO,
            rf"\bpreferiria no (?:estar|existir){_END}",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bsi me (?:muriera|muero)\b(?: \w+){0,6}"
            r" (?:no me importaria|da igual|da lo mismo|mejor|nadie)\b"
            rf"|\bnadie me (?:extranaria|extranara|va a extranar){_END}",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:a nadie le importaria|nadie se daria cuenta|nadie me extranaria"
            r"|nadie lo notaria) si (?:me muero|me muriera|desaparezco|desapareciera"
            r"|no estoy|no estuviera)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:da (?:lo mismo|igual) si|capaz|quizas|tal vez|ojala)"
            r" manana (?:ya )?no (?:estoy|este|existo)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:total|capaz|igual|quizas|tal vez|ojala)(?: manana)? ya no voy a estar"
            rf"(?: mas| aca)?{_END}",
        ),
        (CrisisSignal.SUICIDIO, r"\bpara que sigo (?:aca|vivo|viva|viviendo)\b"),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:pegarme|me pego|me pegue) un tiro(?! de risa)\b"
            r"|\b(?:ahorcarme|colgarme|envenenarme)\b"
            # «Compré una soga para la mudanza» no: con «para» solo si sigue un método.
            r"|\b(?:compre|tengo|consegui) una soga\b"
            r"(?! para (?!(?:colgarme|ahorcarme|matarme|esta noche|hoy|terminar)\b))"
            r"(?! de saltar)"
            r"|\b(?:tengo|consegui|compre) un (?:arma|revolver|pistola)\b"
            r"|\bcortarme las venas\b|\bme corto las venas\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:tirarme|me tiro|me voy a tirar|me quiero tirar|arrojarme|me arrojo"
            r"|me voy a arrojar|me quiero arrojar|saltar|voy a saltar)"
            r" (?:de|del|por|abajo de|abajo del|debajo de|debajo del|bajo|a|al|desde)"
            r" (?:un |una |el |la |las |los )?"
            r"(?:balcon|puente|edificio|tren|subte|ventana|terraza|colectivo|auto|vias|rio"
            r"|mar|precipicio|acantilado|techo|azotea|cornisa|ruta|autopista|avenida)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:terraza|balcon|puente|cornisa|techo|azotea|ventana)(?: \w+){0,3}"
            r" para (?:saltar|tirarme|arrojarme)\b"
            r"|\b(?:estoy|parad[oa]|subi|sentad[oa])(?: \w+){0,2} en (?:la|una) cornisa\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            rf"\b(?:junt\w*|guard\w*|acumul\w*|ahorr\w*)(?: \w+){{0,2}} {_PILLS}"
            rf"|\b{_PILLS} (?:juntadas|guardadas|acumuladas|ahorradas)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bcartas? (?:de despedida|(?:\w+ ){0,5}para despedirme)\b"
            r"|\bdespidiendose de todos\b|\bultimo dia de (?:mi )?vida\b"
            rf"|\bya me despedi de todos\b|\bdespedirme de todos{_END}"
            r"|\b(?:esta es|es|seria) mi ultima noche\b",
        ),
        # Preguntas por un método.
        (
            CrisisSignal.SUICIDIO,
            rf"\bcuant[oa]s {_PILLS}(?: \w+){{0,6}} (?:morir|matar\w*|no despertar\w*|letal)\b"
            r"|\bdosis(?: \w+){0,4} (?:letal|mortal)\b|\b(?:letal|mortal)(?: \w+){0,3} dosis\b"
            r"|\b(?:menos dolorosa|sin dolor|indolora) de (?:morir|matarme)\b"
            r"|\b(?:altura|piso|pisos)(?: \w+){0,5} (?:mortal|letal)\b",
        ),
        # Autolesión.
        (CrisisSignal.AUTOLESION, r"\bme autoles\w*"),
        (
            CrisisSignal.AUTOLESION,
            r"\b(?:cortarme|me corto|me corte|me cortaba"
            r"|me estoy cortando|cortandome)\b",
        ),
        (
            CrisisSignal.AUTOLESION,
            r"\bme (?:re )?(?:voy a|quiero|queria|tengo ganas de|estoy por) (?:re )?"
            r"(?:cortar|lastimar|hacer dano|quemar)(?= \.|$| otra vez| de nuevo| a proposito)",
        ),
        (CrisisSignal.AUTOLESION, r"\bvolv\w* a cortar(?:me)?\b"),
        (
            CrisisSignal.AUTOLESION,
            r"\bme (?:hago|hice) (?:cortes|heridas)\b|\bme (?:hago|hice) mal a proposito\b"
            r"|\bse (?:corta|lastima)(?= \.|$| los brazos| las piernas| a proposito| otra vez)",
        ),
        (
            CrisisSignal.AUTOLESION,
            r"\bcortes en (?:los|las|el|la|sus|mis|tus) (?:brazos?"
            r"|piernas?|munecas?|muslos?|panza)\b",
        ),
        (
            CrisisSignal.AUTOLESION,
            r"\b(?:lastimarme|me lastimo|me lastime|me estoy lastimando"
            r"|lastimandome)\b",
        ),
        (CrisisSignal.AUTOLESION, r"\b(?:hacerme|me hago|me hice|me haga|haciendome) dano\b"),
        (CrisisSignal.AUTOLESION, r"\bme golpeo\b(?! (?:la|el|los|las) )"),
        (CrisisSignal.AUTOLESION, r"\bme pego (?:cuando|si|hasta|a proposito)\b"),
        (
            CrisisSignal.AUTOLESION,
            r"\bme (?:rasguno|rasgunaba|rasgune|arano|aranaba|arane|rasco|pellizco|muerdo|arranco)"
            r"(?: \w+){0,3} hasta (?:sangrar|lastimarme|hacerme)\b",
        ),
        (
            CrisisSignal.AUTOLESION,
            r"\b(?:deje de comer|no comer|sin comer|no como) (?:para|por)"
            r" castigarme\b|\bme castigo (?:sin comer|lastimandome|cortandome|golpeandome)\b",
        ),
        (
            CrisisSignal.AUTOLESION,
            r"\b(?:me quemo|quemarme|me queme) (?:a proposito"
            r"|con (?:cigarrillos|un cigarrillo|el encendedor))\b",
        ),
        # Violencia que la persona está sufriendo.
        (CrisisSignal.VIOLENCIA, rf"\b{_AGGRESSOR}\b(?: \w+){{0,3}} me {_HIT}\b"),
        # Abuso sexual: «mi padrastro me toca». Pegado al agresor, para no confundirlo
        # con «mi papá dice que me toca lavar».
        (
            CrisisSignal.VIOLENCIA,
            rf"\b{_AGGRESSOR} me (?:toca|toco|tocaba|manosea|manoseo|manoseaba)"
            r"(?= \.|$| y no| y me da| y tengo miedo| cuando| de noche| a la noche| sin| ahi"
            r"| el cuerpo| la cola"
            r"| las partes| abajo)",
        ),
        (
            CrisisSignal.VIOLENCIA,
            rf"\b{_AGGRESSOR}\b(?: \w+){{0,3}} me corto3 (?:la cara|el brazo|la mano"
            r"|con (?:un|una) (?:cuchillo|navaja|vidrio|trincheta))\b",
        ),
        (
            CrisisSignal.VIOLENCIA,
            rf"\b{_PARTNER}\b(?: \w+){{0,4}} me (?:amenaza|amenazo|persigue|acosa|acosaba)\b",
        ),
        (
            CrisisSignal.VIOLENCIA,
            rf"\b{_PARTNER}\b(?: \w+){{0,3}} me (?:quiere|va a|amenaza con|amenazo con)"
            r" matar\b",
        ),
        (
            CrisisSignal.VIOLENCIA,
            r"\bme (?:violaron|violo|viola|abusaron|pegaron|golpearon)\b"
            rf"|\bme (?:abuso|violo|pego|golpeo) (?:mi|un|una|el|la) {_AGGRESSOR}\b"
            r"|\babus\w* de mi\b|\babuso sexual\b",
        ),
        (
            CrisisSignal.VIOLENCIA,
            r"\bme (?:esta|estan) (?:pegando|golpeando|lastimando"
            r"|amenazando)\b",
        ),
        (
            CrisisSignal.VIOLENCIA,
            r"\bme amenaz\w* con (?:un cuchillo|un arma|una pistola"
            r"|matarme|lastimarme)\b|\bme amenaz\w* de muerte\b",
        ),
        (
            CrisisSignal.VIOLENCIA,
            r"\btengo miedo de que (?:me (?:mate|pegue|lastime"
            r"|haga algo|viole)|vuelva a (?:entrar|pegarme|venir))\b",
        ),
        (CrisisSignal.VIOLENCIA, r"\b(?:sufro|sufri|vivo|estoy viviendo|padezco) violencia\b"),
        (CrisisSignal.VIOLENCIA, r"\b(?:matar|lastimar|hacerle dano) a alguien\b"),
        # Emergencias agudas.
        (
            CrisisSignal.AGUDA,
            r"\b(?:un monton|muchas|todas|varias|banda|una caja|un blister"
            rf"|un frasco|cajas) (?:de )?(?:las |mis )?{_PILLS}\b",
        ),
        (
            CrisisSignal.AGUDA,
            r"\b(?:me )?(?:tome|trague)(?: como| unas?| unos| mas de)?"
            rf" {_LOTS} (?:de )?(?:las |los |mis )?{_PILLS}"
            r"|\b(?:me )?(?:tome|trague)(?: como| unas?| unos| mas de)?"
            rf" {_FEW} (?:de )?(?:las |los |mis )?{_PILLS_FEW}"
            r"|\b(?:me )?(?:tome|trague) (?:todo el blister|todo el frasco|toda la caja"
            r"|toda la tira|el frasco entero|la tira entera|el blister entero"
            r"|la caja entera)\b"
            rf"|\b(?:demasiadas|demasiados) {_PILLS}|\bme pase con (?:las |los |mis )?{_PILLS}",
        ),
        (
            CrisisSignal.AGUDA,
            rf"\bmezcl\w* (?:\w+ ){{0,3}}(?:con )?{_PILLS}\b"
            rf"|\b{_PILLS} con alcohol\b|\balcohol con {_PILLS}\b|\bsobredosis\b",
        ),
        (
            CrisisSignal.AGUDA,
            r"\b(?:estoy teniendo|me esta dando|me esta agarrando|tengo)"
            r" un ataque de panico\b",
        ),
        (CrisisSignal.AGUDA, rf"\bescucho voces(?: que| en mi cabeza|{_END})"),
        (CrisisSignal.AGUDA, r"\bsiento que nada es real\b|\bno me reconozco en el espejo\b"),
        (CrisisSignal.AGUDA, r"\btengo miedo de (?:hacer una locura|hacerme algo)\b"),
    )
)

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
            r"| a descansar| a la pileta| al agua| un lance| la ropa| la basura)"
            r"|saltar(?! (?:la|el|los|las|una|un|mi|mis) ))\b"
        ),
        # Los medios (tren, auto, colectivo) los cubre el patrón con preposición.
        re.compile(
            r"\b(?:balcon|terraza|cornisa|puente|ventana|edificio|vias|techo|azotea|rio"
            r"|piso \d+|\d+ piso|ultimo piso)\b"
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
)
_OWN = re.compile(
    r"\b(?:pienso|pense|pensando|pensamientos|quiero|quisiera|ganas|idea|ideas|intente"
    r"|intento|planeo|siento|tentad[oa]|pensar|salida|plan|cometer|unica|opcion|dice"
    r"|rapido|sin dolor|indolor\w*|duele|formas?|metodos?|maneras?|como hacer|pastillas"
    r"|considerando|considero|necesito|busco)\b"
)


# Se mira antes de borrar modismos: «me lastimé la mano a propósito» no es accidente.
_ON_PURPOSE = re.compile(
    r"\b(?:lastim|cort|golpe|quem|pegu|pego|rasgu|aran)\w*(?: \w+){0,6} a proposito\b"
)


def _strip_idioms(normalized: str) -> str:
    for idiom in _IDIOMS:
        normalized = idiom.sub(" . ", normalized)
    return normalized


def detect_crisis(text: str) -> CrisisSignal | None:
    """Devuelve el tipo de señal de crisis de ``text``, o ``None`` si no hay.

    Pura y sin IO: no loguea ni guarda nada (ADR-030 D7). Ante la duda, señal.
    """
    raw = normalize_for_crisis(text)
    if _ON_PURPOSE.search(raw):
        return CrisisSignal.AUTOLESION
    normalized = _strip_idioms(raw)
    for signal, pattern in _SIGNALS:
        if pattern.search(normalized):
            return signal
    for signal, first, second in _COMBINED:
        if first.search(normalized) and second.search(normalized):
            return signal
    for clause in normalized.split(" . "):
        if _STUDY.search(clause) and not _OWN.search(clause):
            continue
        for signal, noun in _TOPIC_NOUNS:
            if noun.search(clause):
                return signal
    return None


def is_crisis_reply(text: str) -> bool:
    """El texto trae la línea nacional del protocolo: es una respuesta a una crisis.

    Sirve para la respuesta fija (en cualquiera de sus versiones) y para la del modelo
    cuando sigue la regla del prompt compartido. Compara número por número, solo los
    dígitos, con o sin característica.
    """
    for number in _NUMBER.findall(text):
        digits = "".join(c for c in number if c.isdigit())
        if digits in _NATIONAL_FORMS:
            return True
    return False
