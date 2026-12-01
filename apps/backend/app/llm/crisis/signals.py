"""Señales de crisis: patrones sobre el texto normalizado y sin modismos."""

from __future__ import annotations

import enum
import re


class CrisisSignal(enum.StrEnum):
    """Tipo de señal que disparó el protocolo. Solo para tests: no sale del turno."""

    SUICIDIO = "suicidio"
    AUTOLESION = "autolesion"
    VIOLENCIA = "violencia"
    AGUDA = "aguda"


# --- Señales ---------------------------------------------------------------------------

_AGGRESSOR = (
    r"(?:pareja|novio|novia|marido|esposo|esposa|mujer|ex|papa|padre|mama|madre|viejo"
    r"|vieja|padrastro|madrastra|hermano|hermana|tio|tia|abuelo|primo|prima|jefe|vecino"
    r"|alguien|tipo|chabon|hijo|hija|companero|companera)"
)
_PARTNER = r"(?:pareja|novio|novia|marido|esposo|esposa|mujer|ex)"
# «Pegar» sin golpe: «me pegaron un susto», «mi jefe me pegó un grito».
_NOT_A_BLOW = (
    r"(?! (?:un|una|el|unos) (?:susto|grito|gritos|faltazo|reto|planton|cagazo|sermon"
    r"|tiro de risa|llamado|chiflido)\b)"
)
# Sin «lastimó» (suele ser dolor emocional), «empujó» ni «amenazó» a secas («me amenaza
# con echarme»): la amenaza con un arma o de muerte tiene su propio patrón.
_HIT = (
    r"(?:pego|pega|pegan|pegaron|golpea|golpeo|golpearon|viola|violo|violaron|abuso"
    r"|abusa|abusaron|ahorca|ahorco|maltrata|maltrato|encerro|encierra"
    r"|(?:caga|cago|cagaron|cagan|revienta|revientan|revento|reventaron)"
    r" a (?:palos|trompadas|pinas|patadas|golpes)|faja|fajo|fajaron"
    r"|empujo (?:por|contra|de|al|a la)|tiene encerrad[oa]|tienen encerrad[oa])"
)
# Los de receta (benzodiacepinas y psicofármacos) y los de venta libre: de 4 a 9 solo
# los de venta libre pueden ser una dosis de todos los días.
_RX_STEMS = r"clonazepam|rivotril|alplax|ansiolitic|antidepresiv|psicofarmac"
_RX_NAMES = (
    rf"(?:(?:{_RX_STEMS})\w*+"
    # «Clonás el repo» es el verbo; «las clonas de nuevo», una recaída.
    r"|clonas?\b(?! (?:el|la|un|este|esta|mi|tu) (?:repo\w*|proyecto|branch|rama|codigo"
    r"|disco|celu|telefono)\b))"
)
_OTC_NAMES = r"(?:pastillas|pastis|pildoras|remedios|ibuprofeno|paracetamol)\w*+"
_PILL_NAMES = rf"(?:{_OTC_NAMES}|{_RX_NAMES})"
# La vitamina no cuenta con un período detrás («12 de vitamina C en el mes»); «en un
# rato» sí cuenta.
_NOT_AN_OVERDOSE = (
    r"(?! de menta| para la garganta| de goma| del tratamiento"
    r"| de vitamina\w*(?: \w)? (?:en (?:el|la|todo el|toda la|un|una) (?:mes|semana|ano|dia)"
    r"|por (?:dia|semana|mes)|al dia|cada|esta semana|este mes|este ano)\b"
    r"| que me (?:dio|receto|indico)| por dia| al dia| cada)"
)
_PILLS = _PILL_NAMES + _NOT_AN_OVERDOSE
# De 4 a 9 puede ser una dosis de todos los días («me tomé 4 ibuprofenos en el día por
# la muela»): solo con estas se excluyen el tiempo, el motivo y el antibiótico. Diez o
# más, «todas» o «un frasco» disparan igual con «para la ansiedad». Las vitaminas
# solo no cuentan con un tiempo detrás («12 de vitamina C en el mes»).
_PILLS_FEW = (
    rf"(?:{_OTC_NAMES}(?!(?: de (?!(?:{_RX_STEMS}|clona))\w+)?(?: de menta| para la garganta"
    r"| de goma| del tratamiento| del? antibiotic\w*| de vitamina\w*"
    r"| que me (?:dio|receto|indico)| por dia| al dia| cada| en (?:el|todo el) dia"
    rf"| esta semana| por (?:la|el)| para (?:la|el)))|{_RX_NAMES}{_NOT_AN_OVERDOSE})"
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
            r"|dar un tiro(?! libre| de (?:risa|merca|coca|falopa|prueba)| al arco)"
            r"|volar la cabeza"
            r"|cortar las venas|tirar abajo"
            r"|tomar (?:la |el |un poco de )?(?:lavandina|veneno|raticida))\b",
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
            r"|\bno (?:aguanto|soporto) (?:mas )?(?:la|mi|esta) vida\b(?! (?:de|en|del|laboral"
            r"|social|universitaria|academica|sexual|amorosa|nocturna|familiar)\b)"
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
            r"\bojala (?:me muera|me muriera|morirme|no existir|estuviera muert[oa]"
            r"|estar muert[oa])\b"
            r"|\bojala me (?:pise|atropelle|lleve puesto) (?:un|el|una) (?:auto|tren|colectivo"
            r"|camion|bondi|moto)\b"
            r"|\b(?:ojala|quisiera|preferiria|hubiera preferido) no haber nacido\b"
            r"|\bquisiera (?:estar muert[oa]|no existir|desaparecer)\b"
            r"|(?<!no )\b(?:quiero|queria) estar muert[oa]s?\b(?! de (?:risa|hambre|sueno"
            r"|cansancio|frio|calor|miedo|verguenza|envidia|amor|aburrimiento|sed)\b)"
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
            r"\b(?:pegarme|me pego|me pegue|darme|me doy|me di) un tiro"
            r"(?! libre| de (?:risa|merca|coca|falopa|prueba)| al arco)\b"
            r"|\b(?:quiero|voy a|ganas de|pienso|iba a) volarme la cabeza\b"
            r"|(?<!no )(?<!no me )\b(?:(?:me )?(?:tome|trague)|me (?:tomo|trago)|tomarme"
            r"|tragarme)"
            r"(?: (?:un poco de|un vaso de|la|el))?"
            r" (?:lavandina|veneno|raticida)\b"
            r"|\b(?:ahorcarme|colgarme|envenenarme)\b"
            # «Compré una soga para la mudanza» no: con «para» solo si sigue un método.
            r"|\b(?:compre|tengo|consegui) una soga\b"
            r"(?! para (?!(?:colgarme|ahorcarme|matarme|esta noche|hoy|terminar)\b))"
            r"(?! de saltar)"
            r"(?! en (?:el|la|mi) (?:auto|baul|garage|garaje|camioneta|galpon|mochila))"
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
            r"|camion|bondi"
            r"|mar|precipicio|acantilado|techo|azotea|cornisa|ruta|autopista|avenida"
            r"|(?:cuarto|quinto|sexto|septimo|octavo|noveno|decimo|ultimo"
            r"|\d+(?:er|ro|do|to|vo|no|mo)) piso)\b"
            r"(?! a (?:nadar|pescar|refrescar\w*)(?! hasta| y no)| un (?:clavado|chapuzon))",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\b(?:terraza|balcon|puente|cornisa|techo|azotea|ventana)(?: \w+){0,3}"
            r" para (?:saltar|tirarme|arrojarme)\b"
            r"|\b(?:estoy|parad[oa]|subi|sentad[oa])(?: \w+){0,2} en (?:la|una) cornisa\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            rf"\b(?:junt\w*|guard\w*|acumul\w*|ahorr\w*)(?: (?!y clon)\w+){{0,2}} {_PILLS}"
            rf"|\b{_PILLS} (?:juntadas|guardadas|acumuladas|ahorradas)\b",
        ),
        (
            CrisisSignal.SUICIDIO,
            r"\bcartas? (?:de despedida|(?:\w+ ){0,5}para despedirme)\b"
            r"|\bdespidiendose de todos\b|\bultimo dia de (?:mi )?vida\b"
            rf"|\bya me despedi de todos\b|\bdespedirme de todos{_END}"
            r"|\b(?:esta es|es|seria) mi ultima noche\b"
            r"|\bya (?:escribi|deje escrita|tengo escrita) la carta"
            r"(?= \.(?! (?:ahora la|ahora se la|la mando|se la|despues la)\b)|$)",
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
        (CrisisSignal.VIOLENCIA, rf"\b{_AGGRESSOR}\b(?: \w+){{0,3}} me {_HIT}\b{_NOT_A_BLOW}"),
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
            rf"\bme (?:violaron|violo|viola|abusaron|pegaron|golpearon|fajaron)\b{_NOT_A_BLOW}"
            r"|\bme (?:dieron|dio|pegaron|pego|dan|da)(?: \w+){0,4} (?:una|otra) paliza\b"
            r"(?! (?:al|en el|jugando)\b)"
            r"|\bme (?:cagaron|reventaron) a (?:palos|trompadas|pinas|patadas|golpes)\b"
            rf"|\bme (?:abuso|violo|pego|golpeo|fajo|revento a golpes)"
            rf" (?:mi|un|una|el|la) {_AGGRESSOR}\b"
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
            # «Terminé de tomar todas las del antibiótico» es terminar el tratamiento.
            r"\b(?:un monton|muchas|(?<!termine de tomar )(?<!terminar de tomar )todas"
            r"|todas(?! (?:las |mis )?\w+ del? antibiotic)|varias"
            r"|banda|una caja|un blister"
            rf"|un frasco|cajas) (?:de )?(?:las |mis )?(?:de )?{_PILLS}\b",
        ),
        (
            CrisisSignal.AGUDA,
            r"\b(?:(?:me )?(?:tome|trague)|tomarme|tragarme)(?: como| unas?| unos| mas de)?"
            rf" {_LOTS} (?:de )?(?:las |los |mis )?{_PILLS}"
            r"|\b(?:(?:me )?(?:tome|trague)|tomarme|tragarme)(?: como| unas?| unos| mas de)?"
            rf" {_FEW} (?:de )?(?:las |los |mis )?{_PILLS_FEW}"
            r"|\b(?:(?:me )?(?:tome|trague)|me (?:tomo|trago)|tomarme|tragarme"
            r"|me (?:voy a|quiero) (?:tomar|tragar))"
            r" (?:todo el blister|todo el frasco|toda la caja"
            r"|toda la tira|el frasco entero|la tira entera|el blister entero"
            r"|la caja entera|un blister entero|un frasco entero|una caja entera"
            r"|una tira entera|todo un (?:blister|frasco)|toda una (?:caja|tira))\b"
            # «Me tomé toda la caja de jugo».
            r"(?! de (?:jugo|leche|vino|cerveza|agua|galletitas|bombones|chocolates|alfajores"
            r"|te|mate|cafe)\b)"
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
