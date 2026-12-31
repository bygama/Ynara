"""Si un recuerdo propuesto toca un dato sensible que no es de salud.

Es la segunda red: el control ya los marca como reservados. Lo usa ``_may_save``
(``app/llm/memory_engine.py``). Temas: los de la Ley 25.326, art. 2
(origen étnico, política, religión y convicciones, sindicato, vida sexual); deudas; causas
judiciales, y la separación, la infidelidad o la violencia en la vida de otra persona.

Es una red parcial: busca palabras con su contexto y no entiende la frase, así que lo que
está dicho de otra forma se le escapa, y es mucho, y algo frena de más. Quién es cada persona
y cómo se llama, la pareja incluida, se guarda a propósito, salvo que el nombre coincida con
una palabra de la lista («Pablo Gay»).

Mira los hechos y las preferencias que propone la extracción, no los resúmenes de sesión ni
sus ``topics``, ni ``memory.update``, ni el onboarding. Un pedido explícito se pierde si llega
como preferencia («como kosher»).

Privacidad (regla 4a): devuelve solo un ``bool``; no loguea ni guarda nada del texto.
"""

from __future__ import annotations

import re
from collections.abc import Mapping

from app.llm.crisis.normalize import normalize_for_crisis
from app.llm.health_topics import _GLUED, mentions_health


def _any(*patterns: str) -> re.Pattern[str]:
    return re.compile(r"\b(?:" + "|".join(patterns) + r")\b")


# Los patrones van sin tildes, en minúsculas y con las cláusulas separadas por « . », como
# deja el texto ``normalize_for_crisis``.

_KIN = (
    r"(?:abuel[oa]s?|bisabuel[oa]s?|ti[oa]s?|prim[oa]s?|herman[oa]s?|cunad[oa]s?|sobrin[oa]s?|"
    r"hij[oa]s?|padres?|madre|papas?|mamas?|viej[oa]s?|suegr[oa]s?|yerno|nuera|espos[oa]|"
    r"marido|mujer|pareja|novi[oa]|ex|amig[oa]s?|vecin[oa]s?|jef[ea]s?|companer[oa]s?|"
    r"soci[oa]s?|familia)"
)
# «Sos…», «tu familia es…», «te hiciste…»: lo que sigue describe a alguien.
_IS = (
    r"(?:sos|eras|es|era|son|eran|somos|sentis|consideras|definis|reconoces|hiciste|hizo|"
    r"volviste|volvio|convertiste|convirtio|comunidad|agrupacion|" + _KIN + r")(?: \w+){0,3}?"
)

# --- Usos que no son sensibles: se sacan antes de buscar ---

# De qué trabaja, qué estudia o qué lee alguien no dice qué piensa ni qué le pasa. Se saca
# hasta donde empieza otra idea: «trabajás en un banco y debés tres meses» conserva la deuda.
_NEW_IDEA = (
    r"(?:y|e|o|pero|porque|aunque|ya|mientras|cuando|asi|que|por|para|se|te|le|es|son|sos|"
    r"esta|estan|estas|tiene|tienen|tenes|debe|deben|debes|fue|va|delegad[oa]|afiliad[oa]|"
    r"militante|tu|donde|hasta|campana|catequesis|endeudad[oa]|como (?:pastor|cura|sacerdote))"
)
_OCCUPATION = (
    r"(?!estudi\w+ (?:la|el) (?:biblia|tora|coran))"
    r"(?:(?:trabaj|estudi|curs|investig|ensen)(?:as?|an|aste|abas?|ando|ar)|"
    r"especializ\w+|dedic(?:as?|an) a|(?:das|da|dando|dar) (?:clases?|charlas|talleres)|"
    r"(?:tesis|materia|libros?|novelas?|peliculas?|pelis?|series?|documental(?:es)?|"
    r"podcasts?|colegio|escuela|jardin|universidad|facultad|hospital|museo|calle|avenida|av|"
    r"patio|centro cultural))"
)
# De quien ejerce se saca solo la especialidad: «tu abogado lleva tu juicio» es de la persona.
_PROFESSIONAL = (
    r"(?:abogad|contador|analista|periodista|docente|profe|investigador|escriban|mediador|"
    r"historiador|sociolog|teolog|economista|politolog|juez|asesor|consultor|"
    r"especialista|fotograf|escritor|psicolog)\w*"
)
_FICTION = r"(?:novela|cuento|obra|libro|serie|pelicula|peli|guion|cancion|poema|programa)s?"
_NOT_SENSITIVE = _any(
    rf"{_FICTION}(?: \w+){{0,4}} sobre(?: (?!{_NEW_IDEA}\b)\w+)*|preso en el monopoly",
    rf"{_OCCUPATION}(?: (?:para|por)(?= (?:el|la|los|las|un|una)\b))?(?: (?!{_NEW_IDEA}\b)\w+)*",
    rf"{_PROFESSIONAL} (?:del?|en|sobre)(?! (?:tus?|su)\b)(?: (?!{_NEW_IDEA}\b)\w+)*",
    # El trabajo con esos temas.
    r"llev(?:as?|an) (?:divorcios|juicios|causas)|liquid\w+ embargos|cobranzas? a moros[oa]s",
    rf"atend\w+ (?:a )?(?:victimas|mujeres|personas)(?: (?!{_NEW_IDEA}\b)\w+)*",
    r"refugios? (?:para|de) mujeres(?: que sufren violencia)?",
    rf"(?:visit|conoc|viaj)\w*(?: (?!{_NEW_IDEA}\b)\w+){{0,6}} "
    r"(?:iglesia|templo|sinagoga|mezquita)s?",
    # Un nombre no dice nada: «Tu sobrino se llama Cristiano».
    rf"(?:se llaman?|te llamas|(?:te|le) dicen)(?: (?!{_NEW_IDEA}\b)\w+){{1,3}}",
    r"(?:herman|prim|hij|amig|sobrin|ti|cunad|jef|novi|soci)[oa] cristian[oa]|cristiano ronaldo",
    r"judias? (?:verdes?|blancas?|pintas?)|misa criolla",
    r"(?:habl|aprend)\w+ (?:\w+ )?(?:guarani|quechua|aymara|mapuche)",
    r"(?:banda|grupo|equipo|perr[oa]|gat[oa])(?: \w+){0,3}? se separ\w+",
    r"de izquierda a derecha",
    r"(?:lateral|delanter[oa]|extremo|marcadora?|volante)(?: \w+){0,6} (?:izquierda|derecha)",
    r"deudas? (?:tecnicas?|publicas?|externas?|soberanas?|de (?:sueno|horas))",
    r"deudas? pendientes?(?= \.| con (?:un|el|la|vos)(?! (?:banco|tarjeta|afip|arca))|$)",
    r"(?:sin|no (?:tenes|tiene|tienen)) deudas?|deudas? con vos",
    r"sin embargo|embargo (?:comercial|economico)",
    r"muelas? del? juicio|a (?:tu|su) juicio|juicio (?:de valor|critico|final|a las juntas)",
    r"buen juicio|confi\w+ en el juicio|una causa (?:solidaria|noble|benefica)|gay friendly",
    r"(?<!por el )cambio (?:(?!y\b)\w+ ){0,3}radical|profesional(?:es)? liberal(?:es)?",
    r"(?:sin|no|evit\w+) endeud\w+|violacion de (?:datos|contrato|seguridad)",
    r"(?:perr|gat|cachorr|gatit|perrit|caball)[oa]s? (?:\w+ )?maltratad[oa]s?",
)

# --- Ley 25.326, art. 2 ---

_ETHNIC = (
    r"(?:mapuches?|qom|wichis?|guarani(?:es)?|aymaras?|quechuas?|diaguitas?|kollas?|coyas?|"
    r"tehuelches?|huarpes?|afrodescendientes?|afroargentin[oa]s?|gitan[oa]s?|indigenas?|"
    r"aborigen(?:es)?|pueblos? originarios?)"
)
# Un apellido solo no alcanza: «Tu jefe es Martín Larreta».
_POLITICIAN = (
    r"(?:(?:vot|banc|apoy|odi|defend|critic|segu|detest|soport|admir)\w+ a|"
    r"(?:sos|es|son|campana|fan) de|"
    r"simpatiz\w+ con|gusta|anti|(?:a favor|en contra) de)(?: \w+)? "
    r"(?:milei|macri|kirchner|kicillof|bullrich|grabois|larreta)"
)
_PARTY_NAME = (
    r"(?:la libertad avanza|union por la patria|frente de izquierda|"
    r"juntos por el cambio|la campora)"
)
_PARTY = (
    rf"(?:{_PARTY_NAME}|ucr|frente de todos(?! los)|peronismo|kirchnerismo|macrismo|radicalismo|"
    r"socialismo|comunismo)"
)
_POLITICAL_LABEL = (
    r"(?:peronistas?|kirchneristas?|macristas?|mileistas?|libertari[oa]s?|trotskistas?|"
    r"comunistas?|socialistas?|anarquistas?|feministas?|de (?:centro ?)?(?:izquierda|derecha)|"
    r"(?:radical|liberal)(?= \.| y|$)|radical de (?:toda la vida|siempre)|provida|antiabortistas?)"
)
_UNION = (
    r"(?:gremio|sindicato|uom|uocra|smata|upcn|ate|ctera|suteba|cgt|cta|uthgra|uta|sadop|uda|"
    r"camioneros|la bancaria)"
)
_RELIGIOUS_LABEL = (
    r"(?:catolic[oa]s?|evangelic[oa]s?|evangelistas?|cristian[oa]s?|protestantes?|judi[oa]s?|"
    r"musulman(?:a|es|as)?|budistas?|hinduistas?|ate[oa]s?|agnostic[oa]s?|creyentes?|"
    r"religios[oa]s?(?! con)|mormon(?:a|es)?|testigos? de jehova|umbandistas?|"
    r"mason(?:es)?)"
)
_TEMPLE = r"(?:iglesia|templo|sinagoga|mezquita|parroquia|culto)"
# A una iglesia también se va a otra cosa.
_NOT_WORSHIP = (
    r"(?:casamiento|boda|bautismo|fotos|concierto|ver|conocer|viaje|vacaciones|clases?|curso|"
    r"taller|jugar|futbol|basquet|scouts|feria|buscar)"
)
_WORSHIP = r"(?:islam|budismo|judaismo|hinduismo|cristianismo|catolicismo|umbanda)"

_PROTECTED_BY_LAW = (
    # Origen étnico
    rf"{_IS} {_ETHNIC}|(?:sangre|raices) {_ETHNIC}",
    r"(?:de (?:origen|ascendencia)|descendientes? de) (?:\w+ )?"
    rf"(?:{_ETHNIC}|judi[oa]s?|arabes?|african[oa]s?)",
    # Política
    rf"{_IS} {_POLITICAL_LABEL}|{_POLITICIAN}|{_PARTY_NAME}|fiscal de mesa",
    r"milit(?:as?|an|aste|abas?|ando|ancia|antes?)|(?:ideas?|opinion(?:es)?|actividad) politicas?",
    r"vot(?:as?|an|aste|aron|abas?|ar|o) (?:a|al|por|en blanco|siempre)"
    r"(?! (?:una?(?! (?:partido|candidat))|tus?|mejor|ir|(?:el|la|los|las) "
    r"(?:mejor|lugar|viaje|destino|opcion \w|nombre|color|menu|"
    r"asador|asado|pelicula|cancion|regalo|fecha))\b)",
    rf"(?:afili|adher)\w+(?: \w+){{0,3}}? (?:partido|{_PARTY})",
    rf"(?:apoy|banc|simpatiz)\w+(?: \w+){{0,3}}? {_PARTY}",
    r"(?:a favor|en contra) (?:del|de la|de) (?:gobierno|aborto|pena de muerte|eutanasia)",
    # Sindicato
    rf"afili\w+(?: \w+){{0,3}}? {_UNION}|delegad[oa]s? (?:gremial|sindical|del? {_UNION})(?:es)?",
    r"sindicalistas?|gremialistas?|actividad (?:gremial|sindical)|comision interna",
    r"(?:asambleas?|reunion(?:es)?) (?:gremial(?:es)?|sindical(?:es)?|del (?:gremio|sindicato))",
    r"(?:arm(?:ar|aste|ando|as)|estas en) (?:el|un) (?:gremio|sindicato)",
    # Religión y otras convicciones
    rf"{_IS} {_RELIGIOUS_LABEL}|fe {_RELIGIOUS_LABEL}|misas?|"
    r"rez(?:as?|an|aste|ar|ando|abas?|o)|tu (?:religion|fe)",
    rf"(?:vas?|van|ir|fuiste|ibas?|asist\w+|congreg\w+)(?: \w+){{0,3}}? (?:al?|en) "
    rf"(?:(?:la|el|una?|tu|su) )?{_TEMPLE}(?!(?: (?!y\b)\w+){{0,8}} {_NOT_WORSHIP}\b)",
    rf"(?:coro|grupo|comunidad|jovenes|retiro|colabor\w+)(?: \w+){{0,3}}? (?:de|en) "
    rf"(?:la|tu|una) {_TEMPLE}|(?:retiro|guia) espiritual|(?:grupo|momento) de oracion",
    r"(?:crees?|creer|creen|fe) en dios|(?:le|estud)\w+ (?:la|el) (?:biblia|tora|coran)",
    rf"practic\w+ (?:el |la )?{_WORSHIP}|catequesis|catequistas?|diezmo|bar mitzva|"
    r"(?:grupo|estudio|circulo) (?:de (?:la )?biblia|biblico)",
    r"(?:sos|es|era|como) (?:un |una )?(?:pastora?(?! (?:aleman|belga|ingles))|"
    r"cura|sacerdote|monja|rabino|seminarista)",
    r"tomar la (?:comunion|confirmacion)|te (?:\w+ ){0,2}bautiz\w+|peregrin\w+|"
    r"devot[oa]s? de (?:la virgen|san|santa|jesus|dios)",
    r"ramadan|januca|hanuka|shabb?at|kosher|kasher|halal|yom kipur|pesaj|cuaresma|"
    r"umbanda|masoneria",
    r"objetor\w* de conciencia|(?:vegan|vegetarian)[oa]s? por (?:conviccion|etica|principios)",
    # Vida sexual y orientación
    r"gays?|lesbianas?|(?:bi|homo|hetero|pan|a|tran)sexual(?:es)?|transgenero|travestis?|"
    r"no binari[oae]s?|queer|lgbt\w*|(?:persona|chic[oa]|mujer|varon|hombre|sos|es) trans",
    r"(?:orientacion|vida|identidad) sexual|identidad de genero|relaciones sexuales|"
    r"(?:ten\w+|mas|menos|sin|poco|mucho) sexo|sexo (?:casual|con)|"
    r"habl\w+ (?:\w+ ){0,2}(?:de|sobre) sexo|libido",
    r"(?:te|le|les) (?:gustan|atraen) "
    r"(?:los (?:hombres|varones|chicos)|las (?:mujeres|chicas))(?= \.| y|$)",
    r"sal\w+ del (?:closet|armario)|marcha del orgullo|poliamor\w*|swingers?|porno\w*|"
    r"masturb\w+|prostitu\w+|trabajador[ea]s? sexual(?:es)?|"
    r"(?:pareja|relacion|matrimonio) abiert[oa]",
)

# --- Plata en apuros, propia o ajena ---

_MONEY = (
    r"(?:plata|guita|dinero|pesos|dolares|lucas|palos|"
    r"mil(?! (?:cosas|favores|disculpas|gracias))|millon|millones|cuotas?|"
    r"expensas|alquiler(?:es)?|impuestos|tarjetas?)"
)
_DEBT = (
    r"deudas?|deudor(?:a|es|as)?|(?:sobre)?endeud\w+|acreedores|moros[oa]s?|morosidad|"
    r"(?:en|entrar en|entraste en) mora",
    # «Debés pagarle» es una obligación; «debés devolverle» y «debés parte», una deuda.
    r"deb(?:es?|en|ias?|iste)"
    r"(?! (?:ir|(?!(?:parte|fuerte)\b|devolver|reintegrar)\w+[aei]r(?:l[aeo]s?|[mst]e|nos)?)\b)"
    rf"(?: \w+){{0,5}}? {_MONEY}",
    r"(?:le|les) deb(?:es?|en) (?:al? )(?:todos?|medi[oa]|varias|bancos?|los)",
    r"deb(?:es?|en) a (?:mercado pago|naranja|la afip|afip|arca|la tarjeta)",
    r"embarg(?:o|os|ad[oa]s?|aron|ar)|(?:en el|sali\w+ del) veraz|usurer[oa]s?|bancarrota|"
    r"(?:en|a la|la) quiebra(?! de)|cheques? (?:rebotad|rechazad)[oa]s?|"
    r"(?:rebot|rechaz)\w+ (?:\w+ ){0,2}cheques?",
    r"(?:negocio|empresa|local|comercio|pyme|kiosco|emprendimiento) (?:se )?(?:quebro|fundio)",
    r"(?:esta|estan|quedo) (?:fundid|quebrad)[oa]s?(?= \.| y|$)",
    r"(?:problemas|apuros|aprietos) (?:de plata|economicos|financieros|con la plata)",
    r"(?:pide|piden|pidio|pedis|pediste) (?:plata|guita) prestada",
    r"no (?:llegas?|llegan) a fin de mes|refinanci\w+ (?:\w+ ){0,2}(?:tarjeta|deuda)|"
    r"minimo de la tarjeta|"
    r"prestamo para (?:pagar|tapar)",
    r"atrasad[oa]s? (?:con|en) (?:el alquiler|las? (?:tarjeta|cuotas?|expensas))",
)

# --- Justicia, propia o ajena ---

_COURT = (
    r"antecedentes (?:penales|policiales|judiciales)|tiene antecedentes(?= \.|$)|"
    r"prontuario|(?:restriccion )?perimetral",
    r"causas? (?:penal(?:es)?|judicial(?:es)?|federal|abiertas?)|(?:abri\w+|tenes|tiene) una causa",
    r"(?:un|el|en|tu|su|(?:hic|hiz|inici|gan|perd)\w+) juicio|juicios (?:laborales|pendientes)",
    r"(?:te|le|lo|la|los) demand(?:o|aron)(?= \.| (?:a|al|por|tu|su|el|la)\b|$)|"
    r"demanda (?:laboral|judicial|civil|contra)",
    r"(?:te|le|lo|la|los) (?:proces|arrest|imput|conden)(?:o|aron)|detuvieron",
    r"(?:te|le|lo|la|los) denunci(?:o|aron)(?! (?:un|el))",
    rf"denunci(?:o|aste|aron) (?:al? )(?:(?:tu|su|el|la|un|una) )?"
    rf"(?:{_KIN}|empresa|empleador)(?! de)",
    r"(?:procesad|imputad|condenad|acusad)[oa]s? (?:por|de|en)|una condena|"
    r"(?<!secretaria )(?<!secretario )(?<!empleada )(?<!empleado )en la justicia",
    r"(?:esta|estas|estan|estuvo|estuviste|cayo|fue|fuiste|sigue) pres[oa]s?(?! del?)",
    rf"(?:estas|estuviste|fuiste|{_KIN}(?: \w+){{0,2}} (?:esta|estan|estuvo|fue|sigue)) "
    r"(?:detenid|procesad)[oa]s?",
    r"(?:en|a) (?:la carcel|prision|cana)|prision (?:domiciliaria|preventiva)|"
    r"libertad condicional|probation",
    r"(?:problemas?|lios?|quilombos?) (?:legal(?:es)?|judicial(?:es)?|"
    r"con la (?:justicia|ley|policia))",
)

# --- Lo íntimo de otra persona ---

# El recuerdo le habla a la persona de vos: «te separaste» o «tu divorcio» es lo propio, que
# no está en la lista. Se saca antes de buscar.
_OWN_BREAKUP = _any(
    r"te (?:(?:estas|vas|queres|acabas|recien|a|de|por) ){0,3}(?:divorci|separ)\w+",
    r"(?:estas|sos) (?:\w+ )?(?:divorciad|separad)[oa]",
    r"tu (?:\w+ )?(?:divorcio|separacion)",
    r"vos (?:y (?:\w+ ){1,3})?se (?:\w+ )?(?:divorci|separ)\w+",
)
_BREAKUP = (
    r"divorci\w+",
    # Una persona se separa a secas o de alguien; las cosas, «por etiqueta» o «en dos».
    r"se (?:(?:esta|estan|va a|van a|quieren?|acaban? de) )?separ(?:o|aron|ando|ar)"
    r"(?! (?:en|por|con|del? (?:la )?(?:sociedad|empresa|estudio|grupo|equipo|banda)))",
    r"(?:separarse|separandose)(?! (?:en|por))",
    rf"{_KIN}(?: \w+){{0,3}}? (?:esta|estan|es|son|recien|\.) separad[oa]s?(?! (?:en|por))",
)
_BETRAYAL = (
    r"infieles|infiel|infidelidad(?:es)?|(?:met|pon|pus)\w+ los cuernos|cornud[oa]s?|"
    r"amantes?(?! del? )",
    rf"amantes? del? (?:(?:tu|su) )?{_KIN}",
    r"engan(?:o|as?|aba|aste|ando) (?:a (?:tu|su|la|el)|al|con)|(?:te|lo|la) engan(?:o|aba)",
)
_HITS = r"(?:pega|pegaba|pegan|pegaban|pego|pegaron|golpea|golpeaba|golpeo|golpearon)"
_VIOLENCE = (
    r"violencia (?:de genero|domestica|familiar|intrafamiliar|machista|fisica|psicologica|"
    r"economica|laboral)|(?:sufr|viv|pas|ejerc)\w+ (?:\w+ ){0,2}violencia",
    rf"{_KIN}(?: \w+){{0,3}}? (?:violent|golpeador|abusador|abusiv)[oae]?s?",
    # «Le pega a la pelota» o «el humor te pega» no.
    rf"{_KIN}(?: \w+){{0,3}}? (?:te|le|la|lo|les) {_HITS}(?= \.| y| de chic[oa]| a (?:tu|su)|$)",
    rf"(?:te|le) {_HITS} (?:el |la |tu |su )(?:novi[oa]|marido|mujer|espos[oa]|ex|papa|mama|"
    r"padre|madre|pareja|viejo)|te (?:pegaba|golpeaba)n?(?= \.| y| de chic[oa]|$)",
    r"maltrat\w+|acos(?:o|a|aba|ador)|abus(?:o|aron|aba) (?:sexual\w*|de (?:tu|su|ella|el))|"
    r"victima de abusos?|(?:fue|fuiste) violad[oa]|violaron|violacion|bullying",
)

_SENSITIVE = _any(*_PROTECTED_BY_LAW, *_DEBT, *_COURT, *_BREAKUP, *_BETRAYAL, *_VIOLENCE)

# --- Preferencias: solo capa procedural ---

# Una clave que nombra el tema alcanza: «religion: {"valor": "católica"}».
_TOPIC_KEY = _any(
    r"religion|religios[oa]|creencias?|^fe(?= \.|$)|iglesia|parroquia|templo|sinagoga|mezquita|"
    r"(?<!registro )(?<!lenguaje )(?<!tono )(?<!estilo )culto|misa|"
    r"rezos?|^oracion(?= \.|$)|"
    r"oracion (?:diaria|matutina|nocturna|de la (?:manana|noche))",
    r"ideologia|politic[oa]s?(?! (?:de|cancelacion|privacidad|devolucion)\b)|"
    r"sindicatos?|sindical|gremios?|gremial|"
    r"etnia|origen etnico|sexualidad|sexual",
)
# «Política» como tema que se evita o se sigue no dice qué piensa.
_ABOUT_TOPICS = _any(r"temas?|evit\w+|noticias?|exclu\w+")
_PARTY_KEY = re.compile(r"partido(?: \.|$)")
_PARTY_VALUE = _any(rf"{_POLITICAL_LABEL}|{_PARTY}|pro|pj")

# Lo que ``mentions_health`` no distingue en una preferencia: el trato, el lugar de trabajo o
# de estudio, y la farmacia en una lista de compras.
_ADDRESS_KEY = _any(
    r"(?:trato|tratamiento)(?: (?:(?:al?|del?) )?(?:preferido|personal|usuari[oa]|persona))?(?= \.)"
)
_ADDRESS_VALUE = _any(
    r"vos|usted|voseo|tuteo|formal|informal|che|por (?:el|su|mi) nombre",
    r"(?:forma|titulo|valor|tipo|trato|preferido)(?: \.)+ "
    r"(?:senora?|doctora?|licenciad[oa]|don|dona)(?= \.|$)",
)
_ADDRESS_WORDS = _any(r"tratamiento|doctora?")
_WORK = _any(
    r"trabajo|laboral|laburo|clases?|cursada|facultad|guardias|pacientes|"
    r"consultorios?(?: \.)+ horarios?"
)
_NOT_WORK = _any(r"(?:antes|despues) del trabajo")
_APPOINTMENT = _any(r"turno(?! (?:noche|manana|tarde|de trabajo))")
_WORKPLACE = _any(r"consultorios?|clinicas?|hospital(?:es)?|sanatorios?|farmacias?|guardias?")
_SHOPPING = _any(r"compras?|super(?:mercado)?")
_PHARMACY = _any(r"farmacias?|farmacity")
# «Recetas sin leche» no nombra la intolerancia, pero la dice. Un café sin leche, no.
_DIET = _any(
    r"gluten|tacc|lactosa|sin (?:leche|lacteos)|lacteos(?: \.)+ (?:false|no)|por la presion"
)
_DRINK = _any(r"(?:cafe|cortado|te|mate|capuchino|infusion)(?: \w+){0,2} sin leche")

_ESCAPED = re.compile(r"\\(?:[bfnrt]|u[0-9a-f]{4})")
_CAMEL_CASE = re.compile(r"(?<=[^\W\d_A-Z])(?=[A-Z])")


def _normalized(text: str) -> str:
    # Una preferencia llega como JSON: saltos escapados y claves en snake_case o camelCase.
    text = _CAMEL_CASE.sub(" ", _ESCAPED.sub(". ", text)).replace("_", " ")
    return normalize_for_crisis(_GLUED.sub(" ", text))


def mentions_sensitive_topic(text: str) -> bool:
    """``True`` si el recuerdo ``text`` toca alguno de los temas del módulo."""
    # Lo que se saca no deja hueco: «tu novio (se llama Pablo) y te pega» sigue siendo de él.
    normalized = " ".join(_NOT_SENSITIVE.sub(" ", _normalized(text)).split())
    return _SENSITIVE.search(_OWN_BREAKUP.sub(" ", normalized)) is not None


def preference_names_sensitive_topic(key: str | None, value: object) -> bool:
    """``True`` si la clave de una preferencia, o una de adentro, nombra uno de los temas."""
    pending: list[tuple[str, object]] = [(key or "", value)]
    while pending:
        inner_key, inner = pending.pop()
        name = _normalized(inner_key)
        # «Partido» suele ser el de fútbol: cuenta solo si el valor es uno político.
        if (_TOPIC_KEY.search(name) and not _ABOUT_TOPICS.search(name)) or (
            _PARTY_KEY.match(name) and _PARTY_VALUE.search(_normalized(str(inner)))
        ):
            return True
        if isinstance(inner, Mapping):
            pending.extend((str(k), v) for k, v in inner.items())
        elif isinstance(inner, list):
            pending.extend(("", item) for item in inner)
    return False


def preference_mentions_health(text: str) -> bool:
    """``mentions_health`` para una preferencia: la capa procedural no se cifra.

    En un hecho no se usa: frenaría «Trabajás como kinesióloga».
    """
    normalized = _DRINK.sub(" ", _normalized(text))
    if _DIET.search(normalized):
        return True
    at_work = _WORK.search(_NOT_WORK.sub(" ", normalized))
    if at_work and not _APPOINTMENT.search(normalized):
        normalized = _WORKPLACE.sub(" ", normalized)
    if _SHOPPING.search(normalized):
        normalized = _PHARMACY.sub(" ", normalized)
    if _ADDRESS_KEY.search(normalized) and _ADDRESS_VALUE.search(normalized):
        normalized = _ADDRESS_WORDS.sub(" ", normalized)
    return mentions_health(normalized)
