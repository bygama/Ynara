"""Si un texto habla de salud: medicación, síntomas, embarazo, estudios, sustancias.

Lo usa ``app/llm/model_routing.py`` para que esos turnos vayan siempre al modelo base
(ADR-044). Determinista y sin modelo, sobre la normalización de ``app/llm/crisis`` (sin
tildes, sin mayúsculas, cláusulas separadas por `` . ``).

Prioridad: no dejar pasar. Una falsa alarma cuesta unos centavos; por eso «turno con el
dentista» cuenta. También la salud de una mascota. Pasos:

1. Se sacan los modismos y usos ajenos a la salud («no queda más remedio», «dosis de
   paciencia», «inyección de dependencias»).
2. Palabras que casi siempre son de salud (``_TERMS``), comparadas por cómo suenan
   («hibuprofeno», «pastiya») y, desde siete letras, con un error de tipeo. Un remedio
   que no está en la lista se reconoce por la terminación de su droga («-azepam»).
3. Palabras que dependen de lo que las rodea (``_PATTERNS``): «la presión alta» sí,
   «mucha presión en el trabajo» no.

Privacidad (regla 4a): devuelve solo un ``bool``; no loguea ni guarda nada del texto.
"""

from __future__ import annotations

import re

from app.llm.crisis.normalize import normalize_for_crisis

# --- Vocabulario ---------------------------------------------------------------------

# En singular y sin tildes. ``_sound`` cubre plurales y las faltas de ortografía comunes.
_TERMS = """
remedio pastilla pastillita pasti comprimido capsula jarabe medicamento medicacion medicina
medicado medicada medicar medicarme automedicarme automedicacion antibiotico analgesico
antiinflamatorio antihistaminico antialergico antiacido antidepresivo ansiolitico antipsicotico
anticoagulante anticonvulsivo antigripal antiviral antifebril antiparasitario antimicotico
anticonceptivo anticonceptiva anticoncepcion diuretico laxante sedante somnifero corticoide
corticoesteroide betabloqueante benzodiacepina opioide inhalador nebulizador nebulizacion
nebulizar supositorio inyeccion inyectable inyectar inyectarme ampolla vacuna vacunar vacunarme
vacunacion vacunado vacunada vacunatorio vitamina suplemento probiotico placebo posologia
sobredosis contraindicacion contraindicado contraindicada diu preservativo farmacia farmaceutico
suero

ibuprofeno ibupirac ibupofreno actron paracetamol tafirol termofren tempra aspirina aspirineta
cafiaspirina bayaspirina geniol buscapina sertal novalgina novemina dipirona diclofenac
diclofenaco voltaren cataflam dioxaflex blokium naproxeno naprontag aleve ketorolac keterolac
dolten dorixina klonixinato tramadol meloxicam flexicamin mioflex migral tetralgin ergotamina
sumatriptan paratropina amoxicilina amoxilina amoxidal optamox trifamox azitromicina cefalexina
ciprofloxacina claritromicina penicilina clavulanico bactrim trimetoprima nitrofurantoina
doxiciclina metronidazol omeprazol pantoprazol esomeprazol lansoprazol ranitidina famotidina
reliveran metoclopramida ondansetron domperidona loperamida hepatalgina uvasal alikal mylanta
bismuto simeticona factorag loratadina cetirizina desloratadina levocetirizina fexofenadina
difenhidramina benadryl aerotina decidex qura refrianex bisolvon ambroxol salbutamol ventolin
budesonide seretide neumotex aerocort montelukast prednisona prednisolona meprednisona deltisona
dexametasona decadron betametasona hidrocortisona losartan enalapril lotrial amlodipina
valsartan telmisartan atenolol bisoprolol carvedilol propranolol nebivolol hidroclorotiazida
furosemida lasix espironolactona atorvastatina rosuvastatina simvastatina metformina
glibenclamida insulina ozempic wegovy semaglutida saxenda liraglutida mounjaro tirzepatida
dutide levotiroxina euthyrox metimazol clonazepam rivotril alprazolam alplax lorazepam trapax
diazepam valium bromazepam lexotanil zolpidem somit melatonina sertralina fluoxetina prozac
escitalopram citalopram paroxetina venlafaxina desvenlafaxina bupropion duloxetina amitriptilina
mirtazapina trazodona quetiapina olanzapina risperidona aripiprazol haloperidol clozapina
lamotrigina carbamazepina tegretol valproato valproico valcote levetiracetam topiramato
pregabalina lyrica gabapentina metilfenidato ritalina atomoxetina sildenafil viagra tadalafil
cialis misoprostol mifepristona oxaprost levonorgestrel drospirenona progesterona estradiol
testosterona clotrimazol fluconazol ketoconazol miconazol permetrina ivermectina mebendazol
albendazol nistatina aciclovir oseltamivir isotretinoina roacutan minoxidil finasteride
warfarina acenocumarol sintrom clopidogrel enoxaparina heparina eliquis edoxaban xarelto
rivaroxaban apixaban alopurinol colchicina metotrexato hidroxicloroquina tamoxifeno morfina
codeina oxicodona fentanilo metadona pervinox iodopovidona platsul macril

sintoma fiebre febril afiebrado afiebrada tos catarro resfrio resfriado resfriada gripe
engripado engripada angina mareo mareado mareada nausea vomito vomitar vomite vomitando arcada
diarrea estrenimiento constipado constipada constipacion reflujo hemorroide sarpullido roncha
urticaria eczema dermatitis psoriasis acne alergia alergico alergica jaqueca migrana cefalea
palpitacion taquicardia arritmia desmayo desmayar desmayarme desmaye convulsion escalofrio
sangrado sangrando hemorragia moreton hematoma esguince fractura fracturado fracturada
quebradura contractura luxacion desgarro herida quemadura picadura inflamacion inflamado
inflamada infeccion infectado infectada infectarme contagio contagiar contagiarme contagioso
intoxicacion intoxicado intoxicada intoxicarme veneno raticida envenenado envenenada
envenenamiento deshidratado deshidratada deshidratacion insomnio dolorido dolorida

enfermo enferma enfermedad enfermar enfermarme enferme enfermero enfermera diabetes diabetico
diabetica glucemia hipoglucemia hiperglucemia hipertension hipertenso hipertensa hipotension
hipotiroidismo hipertiroidismo tiroides colesterol triglicerido anemia anemico anemica celiaco
celiaca celiaquia lupus fibromialgia artrosis artritis osteoporosis hernia ulcera cancer tumor
metastasis quimioterapia quimio radioterapia leucemia linfoma acv infarto aneurisma trombosis
embolia epilepsia epileptico epileptica parkinson alzheimer demencia autismo autista tdah
bipolar bipolaridad esquizofrenia bulimia anorexia ansiedad ansioso ansiosa depresion depresivo
trastorno covid coronavirus dengue zika chikungunya sarampion rubeola varicela tuberculosis
hepatitis meningitis neumonia pulmonia bronquitis bronquiolitis asma asmatico asmatica epoc
sinusitis faringitis laringitis otitis conjuntivitis gastritis gastroenteritis apendicitis
colitis celulitis cistitis endometriosis candidiasis micosis herpes hpv vih sida sifilis
gonorrea clamidia chagas vesicula

embarazo embarazada embarazarme embarazar parto cesarea contraccion preeclampsia feto lactancia
amamantar amamantando aborto menstruacion menstrual ovulacion ovulando menopausia endometrio

ecografia radiografia tomografia mamografia papanicolaou colposcopia endoscopia colonoscopia
electrocardiograma electroencefalograma ecocardiograma ergometria espirometria holter biopsia
hemograma hisopado cirugia cirujano quirofano prequirurgico postoperatorio posoperatorio
anestesia transfusion dialisis marcapasos

medico medica doctor doctora dr dra pediatra dentista odontologo odontologa ortodoncista
ginecologo ginecologa obstetra partera cardiologo cardiologa dermatologo dermatologa psicologo
psicologa psiquiatra psiquiatrico traumatologo traumatologa kinesiologo kinesiologa kinesiologia
neurologo neurologa oftalmologo oftalmologa oculista urologo urologa gastroenterologo
gastroenterologa endocrinologo endocrinologa oncologo oncologa otorrino nutricionista nutriologo
reumatologo infectologo alergista terapeuta terapia hospital hospitalizado hospitalizada
hospitalizar sanatorio clinica ambulancia internacion

droga drogado drogada drogarme alcohol alcoholico alcoholica alcoholismo borracho borracha
borrachera emborrachar emborracharme resaca marihuana porro cannabis cocaina extasis mdma lsd
ketamina tusi popper anfetamina metanfetamina heroina crack fumar fumo fumador fumadora
cigarrillo vapear vapeo vapeador nicotina tabaco abstinencia adelgazar ayunas

farmaco psicofarmaco calmante purgante antidoto valeriana manzanilla boldo passiflora pasiflora
ginseng ashwagandha cbd thc homeopata homeopatia homeopatico acupuntura desinflamante
desinflamatorio antihipertensivo hipoglucemiante antiemetico antiespasmodico antidiarreico
antiseptico antitetanica antirrabica antirretroviral broncodilatador expectorante mucolitico
antitusivo descongestivo neuroleptico hipnotico anestesico estatina inmunosupresor hormona
hormonal anabolico esteroide gragea tableta blister pomada unguento colirio enema ovulo jeringa
vendaje gasa curita termometro tensiometro oximetro glucometro barbijo muletas ferula parenteral
endovenosa endovenoso intramuscular subcutanea sublingual electrolito creatina colageno biotina
supradyn berocca redoxon ferranin anemidox maltofer pedialyte energizante

ibu ibuevanol ibuxim druisel ponstin ponstil mefenamico panadol tylenol cardioaspirina supradol
sinalgico klosidol oxadisten rodinac metaflex buprenorfina tapentadol etoricoxib celecoxib
celebrex piroxicam feldene indometacina mobic nimesulida profenid ketoprofeno imigran pridinol
ciclobenzaprina carisoprodol tizanidina baclofeno hioscina trimebutina miopropan propinox diclo
amoxi dipi tafi sertra quetia esci fluoxe alpra omepra metfor cefa azitro venla lamotri risper
lidocaina xylocaina benzocaina

amixen zitromax klaricid augmentin keforal cefuroxima ceftriaxona cefadroxilo ciriax
levofloxacina macrodantina fosfomicina monurol gentamicina tobramicina tobradex eritromicina
minociclina clindamicina mupirocina vancomicina ampicilina nitrofurazona furacin rifocina
rifampicina isoniazida norfloxacina tinidazol secnidazol flagyl sulfametoxazol

dexalergin dexclorfeniramina clorfeniramina hexaler clarityne aerius rupatadina bilastina
ebastina hidroxicina ataraxone alernix nasonex mometasona fluticasona flixonase oximetazolina
rinocort dramamine dimenhidrinato meclizina cinarizina betahistina microser

ulcozol nexium rabeprazol sucralfato gaviscon milanta pepsamar chofitol bagohepat lactulosa
lactulona bisacodilo dulcolax picosulfato agarol enterogermina floratil peptobismol mucosolvan
aseptobron vaporub symbicort ipratropio acetilcisteina oscillococcinum propolis celestone
corteroid triamcinolona clobetasol metilprednisolona

losacor ramipril lisinopril perindopril candesartan irbesartan olmesartan diovan concor
metoprolol amiodarona atlansil digoxina diltiazem verapamilo nifedipina lercanidipina
clortalidona indapamida nitroglicerina isosorbide clonidina alfametildopa lipitor ezetimibe
fenofibrato clexane dabigatran pradaxa plavix ticagrelor prasugrel cilostazol nadroparina
fraxiparina

insu glucophage islotin gliclazida glimepirida sitagliptina januvia vildagliptina galvus
empagliflozina jardiance dapagliflozina forxiga lantus toujeo tresiba novorapid humalog levemir
glargina lispro degludec trulicity dulaglutida victoza rybelsus retatrutida danantizol

clonagin clonaz rivo sedovanol leptic diocam tranquinal xanax emotival clobazam midazolam
dormicum flunitrazepam rohypnol eszopiclona melatol lexapro zoloft atenix foxetin paxil aropax
elafax effexor pristiq cymbalta vortioxetina brintellix wellbutrin odranal remeron tryptanol
clomipramina anafranil imipramina agomelatina fluvoxamina ceglution seroquel zyprexa risperdal
abilify lurasidona paliperidona lapenax halopidol levomepromazina nozinan clorpromazina lamictal
depakote divalproato oxcarbazepina fenitoina epamin fenobarbital keppra lacosamida rubifen
strattera lisdexanfetamina vyvanse adderall modafinilo armodafinilo donepecilo memantina
levodopa sinemet madopar pramipexol biperideno akineton

yasmin yasminelle yaz femexin marvelon mercilon miranova microgynon microvlar nordette cerazette
slinda qlaira nuvaring mirena jaydess implanon nexplanon mesigyna postinor segurite ulipristal
desogestrel gestodeno ciproterona etinilestradiol dienogest visanne clomifeno letrozol
anastrozol utrogestan androcur evatest anticonce

vardenafil levitra tamsulosina dutasterida oxibutinina terbinafina valaciclovir lisovir valtrex
tamiflu paxlovid truvada dolutegravir nopucid benznidazol praziquantel adapalene caladryl
merthiolate quadriderm hipoglos bepanthen betadine povidona botox latanoprost timolol humira
adalimumab azatioprina micofenolato tacrolimus ciclosporina leflunomida sputnik astrazeneca
sinopharm gardasil bcg

cagadera descompostura churrete diarreico empacho empachado empachada torticolis ciatica ciatico
lumbago lumbalgia calambre pinchazo palpita chichon forunculo absceso pus supurar supura
supurando costra verruga juanete orzuelo piojo pediculosis sarna ladilla garrapata sabanon afta
llaga caries flemon ganglio nodulo quiste mioma polipo varices edema hinchazon picazon comezon
acufeno tinnitus vertigo lipotimia sincope sofoco ronquera afonico afonica disfonia carraspera
estornudo estornudar flema ronquido apnea bruxismo hormigueo entumecido entumecida incontinencia
almorranas puntada rascarme sobrepeso calvicie electrocutado electrocutada estrenido estrenida
cicatriz cicatrizar sutura hipo descompensado descompensada descompensacion tiritando nauseoso
acalambrado acalambrada agujetas traumatismo conmocion necrosis gangrena septicemia

rinon rinones higado prostata utero ovario pancreas menisco ligamento tendon tendinitis
cervicales lumbares vertebra escoliosis bursitis fascitis epicondilitis esclerosis miastenia
neuralgia neuropatia trigemino vitiligo rosacea melanoma carcinoma sarcoma mieloma cirrosis
pancreatitis hepatico insuficiencia crohn diverticulitis helicobacter salmonela triquinosis
botulismo hantavirus leptospirosis toxoplasmosis paludismo malaria mononucleosis paperas
escarlatina tetanos culebrilla impetigo laberintitis rinitis amigdala amigdalitis glaucoma
miopia astigmatismo presbicia estrabismo poliquistico poliquisticos prolactina hashimoto hiv
varicocele asperger tourette tca tda insulinorresistencia prediabetes prediabetico prediabetica
deprimido deprimida deprimirme psicosis psicotico psicotica burnout atracon obesidad obeso obesa
desnutricion comorbilidad patologia congenito

embarace parir ereccion eyaculacion impotencia mollera gestacion gestante obstetrico puerperio
posparto postparto fertilidad infertilidad fertilizacion inseminacion destete mastitis ive
menarca premenstrual indispuesta indisponerme indispuse coito anticoncepcional

doppler ecodoppler centellograma densitometria laparoscopia artroscopia cateterismo cateter
stent bypass angioplastia puncion audiometria espermograma urocultivo hepatograma coagulograma
hematocrito leucocito plaqueta globulos ferritina creatinina bilirrubina hemoglobina
transaminasas tsh psa ldl hdl glicemia antigeno anticuerpos quirurgico quirurgica posoperatoria
posquirurgico amputar amputacion trasplante transplante protesis implante extirpar cauterizar

kinesio kine psico gine odonto nutri clinico pediatria cardiologia dermatologia ginecologia
odontologia ortodoncia endodoncia muela traumatologia neurologia urologia oftalmologia oncologia
psiquiatria nefrologo nefrologa hepatologo hepatologa proctologo proctologa flebologo flebologa
neumonologo neumonologa hematologo hematologa inmunologo inmunologa geriatra geriatrico
fonoaudiologo fonoaudiologa podologo podologa quiropractico quiropractica osteopata obstetrica
obstetricia mastologo mastologa consultorio farmacity rehabilitacion paramedico paramedica

pucho faso tuca vape vaper iqos hachis cogollo keta poxiran poxirran ghb dmt ayahuasca peyote
tripi psilocibina lisergico narcotico estupefaciente adicto adicta adiccion recaida desintoxicar
desintoxicacion drogue drogo alcoholemia

veterinario veterinaria veterinarias castrar castracion castrado castrada desparasitar
desparasitado desparasitada desparasitante moquillo parvovirus leishmaniasis
""".split()

# Terminaciones de las drogas y de las enfermedades: cubren lo que no está en la lista.
_DRUG_ENDINGS = """
azepam azolam prazol olol statina cilina micina floxacina ciclina oxetina gliptina gliflozina
glutida parina umab ximab tinib conazol nidazol bendazol dipina tiazida semida lukast ratadina
tirizina profeno coxib triptan setron nisona nisolona metasona gestrel estradiol barbital ocaina
ciclovir
""".split()
# «Permitís» y «omitís» no son enfermedades.
_ILLNESS_ENDING = re.compile(r"(?<!m)itis$|algia$|ectomia$")

# Palabras comunes que quedan a una letra de un término.
_LOOKALIKES = """
alegria coordina meditacion meditar meditado meditando mediacion mediado mediada medicion
factura facturado facturada psicologia ocultista integracion interaccion marcado marcada mapeado
mapeada sagrado sagrada secante relajarte pantera portera partiera picadora migrada migraba
decencia reflejo contractual consultoria adicion implanta implanto implantar inyector nostalgia
ensartan adicionar adiciona adicione admision agonico agonica amapola amonico animico animica
animoso animosa apuntar apuntara artista ascenso asiatico asiatica ateismo audicion bateador
borrasca cantaro cantico caotico caotica celebre celebren celebres celtico celtica censara
cercaste cerraste cesante cesaria citrico citrica clerical cochina cocinar cocinan cocinas
cohesion colibri combustion comenzo compulsion condena convexo creativa critico critica deciden
descaro desagarro desgarbo despide decente deserte destelle detecte detente disponia doctoral
dragado dragada emotiva empacado empacada esferoide estatica estirar estirara estirare estreno
estrenada estrenado estruendo extendido extendida extradito facturar facturan facturando
folletin germina getstate gustacion heroica hipertexto implanten implaste inflexion infestado
infestada jaqueta ladrilla lanilla levitar loteria macaria malasia maquillo marciana mariana
mediador mediocre miranda monarca necrologia nominan nordeste noreste panacea pancera panceta
pension planeta plaquita postdata queratina recaudas rectada reedito refirio refugio remaron
remendo rozaste seguirte seguiste senatorio solidemos superado superados superar superara
superando suputar susurrar susurrando tablear toquete topografia torrente trabada tramado
tramando trovada trucada trufada tumbada turbada vayanse vendame vendase vertido viscosa vistosa
vitrina volcaren volaren empatico enfatico eleccion campante manzanita ortodoxia pautada
pintada puntado punteada molerla mataria
""".split()


def _singular(word: str) -> str:
    return re.sub(r"(?<=[dlnrs])es$|s$", "", word)


def _sound(word: str) -> str:
    """Cómo suena la palabra, en singular: «hibuprofenos» e «ivuprofeno» dan lo mismo."""
    word = _singular(word)
    word = word.replace("ll", "y").replace("ch", "#").replace("h", "").replace("#", "ch")
    word = word.replace("v", "b").replace("z", "s").replace("x", "s").replace("ps", "s")
    word = re.sub(r"qu(?=[ei])|q|c(?![eih])", "k", word)
    word = re.sub(r"c(?=[ei])", "s", word)
    word = re.sub(r"g(?=[ei])", "j", word)
    word = re.sub(r"n(?=[bp])", "m", word)
    return re.sub(r"([a-z])\1", r"\1", word)


# Una sigla o palabra corta se compara tal cual: por el sonido, «vi» sería «vih».
_SOUND_MIN = 5
# Desde este largo se perdona un error de tipeo: en una palabra corta, una letra de
# diferencia suele ser otra palabra («fiebre» y «liebre»).
_TYPO_MIN = 7


def _spellings(word: str) -> set[str]:
    """La palabra, escrita y como suena, y ella sin cada una de sus letras, menos la primera.

    Dos palabras a una letra de diferencia (de más, de menos, cambiada o invertida con la
    de al lado) comparten alguna. La primera letra casi nunca se tipea mal, y cambiarla da
    otra palabra («dedicado» y «medicado»).
    """
    forms = {form for form in (_singular(word), _sound(word)) if len(form) >= _TYPO_MIN}
    return forms | {form[:i] + form[i + 1 :] for form in forms for i in range(1, len(form))}


_DRUG_ENDING_SOUNDS = tuple(map(_sound, _DRUG_ENDINGS))
_LOOKALIKE_SOUNDS = frozenset(map(_sound, _LOOKALIKES))
_SHORT_TERMS = frozenset(term for term in _TERMS if len(term) < _SOUND_MIN)
_TERM_SOUNDS = frozenset(_sound(term) for term in _TERMS if len(term) >= _SOUND_MIN)
_LONG_SPELLINGS = frozenset().union(*map(_spellings, _TERMS))


def _is_term(word: str) -> bool:
    if len(word) < _SOUND_MIN:
        return word in _SHORT_TERMS
    if _singular(word) in _SHORT_TERMS:
        return True
    sound = _sound(word)
    if sound in _LOOKALIKE_SOUNDS:
        return False
    if sound.endswith(_DRUG_ENDING_SOUNDS) or _ILLNESS_ENDING.search(word):
        return True
    return sound in _TERM_SOUNDS or not _LONG_SPELLINGS.isdisjoint(_spellings(word))


# --- Modismos ------------------------------------------------------------------------

_DEVICE = (
    r"(?:pc|compu|computadora|note|notebook|laptop|maquina|celu|celular|telefono|tablet|pendrive|"
    r"disco|servidor|server|router|windows|android|mail|archivos?|link)"
)

_PLANT = (
    r"(?:planta(?!s? del? (?:los |mis |mi )?pies?)|plantin|potus|cactus|suculenta|arbol|"
    r"arbolito|rosal|limonero|helecho|orquidea|"
    r"tomatera|tomate|albahaca|menta|lavanda|ficus|monstera|jazmin|maceta|huerta|cesped)s?"
)

_NOT_HEALTH = re.compile(
    r"\b(?:"
    + "|".join(
        (
            # remedio, pastilla, dosis, gotas
            r"no (?:(?:me|te|le|nos|les) )?(?:queda|quedo|quedaba|hay|habia|tiene|tienen) (?:mas|"
            r"otro|ningun) remedio",
            r"no (?:hay|habia|tiene|tienen) remedio(?! para)",
            r"(?:sin|santo|ni modo ni) remedio(?= \.|$)|que remedio(?= \.|$| (?:me |nos )?queda)",
            r"(?:es |fue |sale |salio )?peor el remedio(?: que la enfermedad)?",
            r"el remedio (?:es|fue|sale|salio|resulto|termino siendo) (?:mucho )?peor(?: que la "
            r"enfermedad)?",
            r"(?:villa|barrio|estacion|tia|dona|llam\w+) remedios|remedios (?:de escalada|la "
            r"bella)",
            r"pastillas? (?:(?:de|para) (?:(?:el|la|los|las|mi) )?(?:freno|caldo|menta|jabon|"
            r"cloro|chocolate|encendido|goma|guitarra|bajo|viola|inodoro|bano|pileta|piscina|auto|"
            r"moto|bici|bicicleta|lavavajillas|lavarropas|mosquitos|frenos|inodoros|guitarras)|"
            r"humbucker\w*|single|delanteras?|traseras?|tic ?tac)",
            r"(?:guitarra|viola|stratocaster|telecaster|les paul|frenos?|inodoro|pileta|"
            r"lavavajillas) (?:(?:con|de|las|los|unas|nuevas|le|cambie|cambiarle|tiene|trae|usa|"
            r"lleva) ){0,4}pastillas?",
            r"pastillas? y discos?|discos? y pastillas?",
            r"tabletas? (?:de (?:chocolate|turron)|grafica\w*|digitalizadora\w*|samsung|android)",
            r"a toda pastilla",
            r"dosis (?:diaria |semanal |extra |justa |alta |buena |doble |minima |gran )?de (?:mi "
            r"|tu |un poco de )?(?:paciencia|humor|realidad|realismo|emocion|misterio|terror|"
            r"violencia|dopamina|serotonina|cafe|mate|futbol|netflix|memes?|series?|noticias|"
            r"siesta|esperanza|fe|disciplina|autoestima|calma|tranquilidad|caos|romance|accion|"
            r"aventura|magia|color|naturaleza|lectura|poesia|rock|cumbia|mimos|abrazos|dulzura|"
            r"critica|autocritica|verdad|polemica|talento|trabajo|esfuerzo|voluntad|optimismo|"
            r"amor|alegria|energia|motivacion|locura|suerte|azucar|cultura|adrenalina|creatividad|"
            r"sarcasmo|ironia|nostalgia|diversion|confianza|buena onda|musica|inspiracion|coraje|"
            r"humildad|sentido comun|entusiasmo|sol|ternura|drama)",
            r"gotas? de (?:agua|lluvia|limon|vainilla|aceite|sudor|rocio|sangre fria|esencia|"
            r"pintura|chocolate|vinagre|salsa|tinta|edulcorante|petroleo|perfume|leche|miel|"
            r"anilina|colorante|pegamento|silicona|tabasco|soja|lima|resina)",
            r"(?:la|ultima) gota que \w+",
            r"capsulas? (?:(?:(?:de|para) (?:(?:el|la|mi) )?)?(?:cafe|cafeteras?|nespresso|dolce "
            r"gusto|maquina)|del tiempo|espacial\w*|de (?:escape|gelatina vacia))",
            r"(?:cafetera|nespresso|dolce gusto) (?:(?:con|de|las|los|unas|usa|lleva|trae|tiene|"
            r"compatibles) ){0,4}capsulas?",
            r"jarabe de (?:arce|maiz|azucar|chocolate|glucosa|agave|frutilla)",
            r"(?:archivos?|aire|formato|carpetas?|imagen|imagenes|video) comprimid[oa]s?",
            # inyección, vacuna, virus, infección
            r"(?:inyeccion|inyect\w+) (?:(?:de|le|mas|mucha?|un poco de|algo de|un|una|al|a la|el|"
            r"la|\w+ (?:millones|mil|palos) de) ){0,3}(?:dependencias?|sql|codigo|scripts?|html|"
            r"css|javascript|prompts?|servicios?|datos|combustible|nafta|capital\w*|fondos|dinero|"
            r"plata|guita|dolares|pesos|liquidez|inversion\w*|recursos|tinta|plastico|electronica|"
            r"energia(?! b| vita)|optimismo|vida|animo|entusiasmo|adrenalina|proyecto|negocio|"
            r"empresa|economia)",
            r"inyectora? de (?:plastico|tinta|combustible)|inyectores",
            r"(?:carne|leche|ganado|cria|produccion) vacuna",
            rf"virus (?:informatico|troyano|(?:(?:en|de|del|a|al) )?(?:(?:el|la|mi|tu|su|un|una) "
            rf")?{_DEVICE})",
            r"virus que (?:borra|roba|encripta|infecta (?:archivos|la pc|la compu))\w*",
            rf"{_DEVICE} (?:(?:tiene|tenia|agarro|pesco|esta|puede|tener|con|un|algun|se|le|lleno|"
            rf"llena|de|quedo|entro|metio|por) ){{0,5}}(?:virus|infectad[oa]s?)",
            r"cancer de la (?:corrupcion|sociedad|politica)|hemorragia de (?:divisas|reservas|"
            r"dinero)",
            r"contraccion(?:es)? (?:economica|del (?:pbi|mercado|consumo|gasto)|de la (?:economia|"
            r"demanda|actividad))|terapia de (?:choque|shock) (?:economic\w+|fiscal)",
            r"(?:historia de la|la mejor) medicina|suplemento (?:dominical|literario|cultural|"
            r"deportivo|del diario|de cultura)",
            r"(?:proyecto|tramite|cliente|proveedor|mudanza|obra|sistema|codigo|bug|impuestos?|"
            r"papeleo|jefe|tema|auto|viaje|informe|reforma) (?:es |son |fue |era |resulto |me "
            r"trae |trae ){1,2}(?:un |una |mucho |muchos |puro |puros )?dolor(?:es)? de (?:cabeza|"
            r"huevos|ovarios)|(?:verdadero|flor de) dolor de cabeza",
            r"me enferma (?:que|cuando|la gente|la impunidad|la burocracia)|enferm[oa]s? (?:de|"
            r"por) (?:celos|poder|amor|futbol|river|boca|la guita)",
            r"ni en pedo|me fum\w+ (?:\w+ ){0,3}(?:reunion\w*|capitulos?|serie|clase|charla|libro|"
            r"temporadas?|cola|viaje|pelicula)",
            r"se me (?:partio|rompio|parte|rompe) el corazon|se me (?:cae|cayo) la cara de "
            r"verguenza",
            r"me quebre (?:en|con|durante) (?:el|la|un|una) (?:parcial|examen|final|reunion|"
            r"entrevista|charla|llamada|discurso)",
            r"dolor de la (?:perdida|ausencia)|(?:veneno|muela) del? (?:la |el )?(?:envidia|odio|"
            r"rencor|molino)",
            # guardia
            r"guardia (?:del? (?:edificio|barrio|seguridad|banco|country|consorcio|museo|shopping|"
            r"boliche|infanteria)|civil|nacional|urbana|costera|real|suiza|vieja|imperial)",
            r"(?:el|un|al|del|los|cambio de|en|vieja|joven) guardias?",
            r"baj(?:o|a|e|ar|es|en|amos|aron) la guardia|guardia (?:pasiva|de (?:sistemas|"
            r"soporte))",
            # enfermedades que son otra cosa
            r"(?:signo|horoscopo|ascendente|sol|luna|soy|tropico|sos)(?: de| en| para)? cancer",
            r"cancer (?:ascendente|con ascendente|y (?:leo|piscis|escorpio|aries|tauro))",
            r"fiebre (?:\w+ ){0,2}(?:con|por|del?) (?:(?:el|la|las|los) )?(?:figuritas|mundial|"
            r"futbol|padel|cripto\w*|ia|labubu\w*|pokemon|black friday|hot sale|dolar|compras|"
            r"juego|serie)",
            r"fiebre (?:mundialista|consumista|(?:del?|de la|de las|de los) (?:oro|sabado|mundial|"
            r"futbol|figuritas|consumo|ia|cripto\w*|compras|ventas))",
            r"la gran depresion|gran depresion (?:del?|norteamericana|economica)|zona de depresion",
            r"depresion (?:economica|tropical|geografica|atmosferica|mundial|del? (?:los |ano "
            r")?(?:30|29|19[23]\d|treinta|terreno|salado|suelo))",
            r"fractura (?:hidraulica|social|politica|interna|generacional|geologica|partidaria|"
            r"(?:en|de|del) (?:el |la )?(?:partido|bloque|coalicion|alianza|gobierno|sociedad|"
            r"oficialismo|oposicion))",
            r"(?:es|fue|era|sera|resulto|parece|hacer\w*|siempre) un parto(?= \.|$| (?:que|"
            r"conseguir|hacer|llegar|encontrar|armar|terminar|coordinar|sacar|estacionar|cada|"
            r"esto|eso))",
            r"(?:reunion|tramite|mudanza|entrega|viaje|proyecto|obra|informe|tesis|final|parcial|"
            r"negociacion|cierre) (?:es|fue|era) un parto",
            r"parto (?:de (?:ideas|los montes|la montana)|creativo)",
            r"cirugia (?:mayor |a corazon abierto )?(?:del?|al|a la|en el|en la) (?:la |los "
            r")?(?:codigo|presupuesto|proyecto|gabinete|texto|informe|gasto|repo\w*|base de datos|"
            r"empresa|estado|legacy|planilla|excel)",
            r"(?:codigo|proyecto|texto|informe|presentacion|script|excel|planilla|guion|ensayo|tp|"
            r"monografia|tesis) (?:necesita|requiere|precisa|pide|merece) (?:una |un poco de "
            r")?cirugia(?: mayor)?",
            r"cirugia (?:mayor )?(?:a|en) (?:este|esta|ese|esa|mi|tu) (?:codigo|excel|planilla|"
            r"texto|informe|proyecto|presupuesto|presentacion|repo\w*|guion|tp|documento|auto|"
            r"moto)",
            r"(?<!del )(?<!de la )(?:proyecto|empresa|negocio|club|economia|pyme|codigo|local) "
            r"(?:(?:esta|sigue|quedo|entro|anda) )?(?:en|de) (?:terapia(?: intensiva)?|coma|"
            r"cuidados intensivos)",
            r"(?:serie|juego|jueguito|musica|novela|libro|cancion|podcast|app|tiktok|instagram|"
            r"chocolate|cafe|pelicula|saga) (?:(?:nueva|nuevo|ya|me|realmente) ){0,2}(?:es|son|"
            r"parece) una droga",
            rf"(?:trasplant\w+|transplant\w+) (?:\w+ ){{0,3}}{_PLANT}",
            rf"{_PLANT} (?:(?:tiene|esta|con|un|unos|se|le|salieron|agarro|lleno|llena|de|parece) "
            rf"){{0,4}}(?:enferm[oa]s?|infectad\w+|hongos?)",
            r"(?:al lado|enfrente|frente|a la vuelta|cerca|atras|detras|pasando|cuadras?|metros|"
            r"esquina|altura|entre) (?:de la|del|de una|de un|al|a la|de|la|el) (?:farmacia|"
            r"hospital|clinica|sanatorio|veterinaria|salita|consultorio)",
            r"radiografia de (?:(?:la|el|un|una|los|las) )?(?:pampa|sociedad|clase|crisis|pais|"
            r"empresa|mercado|argentina|pobreza|economia|elecciones|votantes?|consumidor)",
            r"enfermo imaginario|medico (?:a palos|de su honra)|tiempos del colera|doctor fausto",
            r"(?:precision|pulso|manos?) (?:de cirujano|quirurgica)|de manera quirurgica",
            r"(?:partido|final|precios?|cierre|vista|ritmo|curvas|definicion|paisaje|gol) de "
            r"infarto",
            r"(?:me|te|le) quema la cabeza|casi me (?:da|dio|agarra|agarro|muero de) un infarto",
            r"alergi(?:a|co|ca) (?:a|al) (?:los (?:lunes|politicos|domingos)|trabajar|trabajo|"
            r"madrugar|excel|compromiso|las (?:reuniones|mentiras|matematicas)|la (?:matematica|"
            r"burocracia|mentira))",
            r"(?:risa|energia|alegria|ritmo|cancion|entusiasmo|sonrisa) (?:es |muy |re "
            r")?contagios[oa]",
            r"contagi\w+ (?:(?:de |la |las |el |los |su |tu |esa |ese )*)(?:risa|alegria|energia|"
            r"entusiasmo|ganas|buena onda|optimismo|bostezo)",
            r"adict[oa]s? (?:a|al) (?:trabajo|laburo|series?|la serie|futbol|celu\w*|cafe|mate|"
            r"chocolate|las series|los memes|tiktok|instagram)",
            r"transistor(?:es)? bipolar\w*|(?:orden|mundo|conflicto) bipolar",
            r"paralisis por analisis|levanto ampollas|resonancia (?:en fisica|de schumann)",
            r"frecuencia de resonancia|se oper(?:o|a|aron) (?:un|una) (?:cambio|transformacion)",
            r"(?:karl|segun|para|filosofo|citar? a|leer a) popper|popper (?:dice|dijo|plantea|"
            r"propone|critic\w+|y (?:kuhn|lakatos|hayek|feyerabend))",
            r"clona(?:r|me|lo|la|rlo|rla|rme|melo|mela|ndo|do|da|ron)? (?:(?:el|la|los|las|un|una|"
            r"este|esta|ese|esa|mi|tu|al) )?(?:repo\w*|proyecto|branch|rama|git\w*|disco|voz|"
            r"tarjeta|pagina|web|vm|maquina|base|evento|tarea|recordatorio|reunion|lista|nota|"
            r"archivo|doc|documento|plantilla|planilla|hoja|carpeta|perfil|sitio|cuenta)s?",
            r"(?:quem|romp|part|explot|estall)\w+ la cabeza (?:estudiando|pensando|programando|"
            r"laburando|trabajando|tratando|leyendo|buscando|resolviendo|con (?:est[eoa]|eso|"
            r"algebra|matematica|fisica|el (?:tp|codigo|examen|parcial)|la tesis))",
            # estudiar una carrera no es hablar de la salud propia
            r"(?:facultad|facu|carrera|ingreso|estudiantes?|estudi(?:o|a|ar|e|ando)|nobel|"
            r"recib\w+ (?:de|en)|anotarme|inscribirme) (?:(?:a|de|en|la carrera de) )?(?:medicina|"
            r"enfermeria|farmacia|odontologia|kinesiologia|veterinaria|obstetricia|psiquiatria)",
            r"clinicas? (?:de (?:futbol|tenis|basquet|hockey|padel|rugby|ventas|surf|musica|"
            r"bateria|guitarra)|deportivas?)",
            r"ojo clinico|doctora? (?:en (?:fisica|quimica|historia|derecho|filosofia|economia|"
            r"letras|matematicas?|ciencias?|ingenieria|biologia|sociologia|educacion)|honoris|"
            r"strange|who|house|octopus|doom|jekyll|zhivago)",
            r"(?:calle|avenida|av|estacion|plaza|pasaje) (?:doctor|doctora|dr|dra|hospital\w*)",
            r"(?:trastorno|transtorno) (?:de|en) (?:los planes|horarios?)",
            r"antivirus",
            r"abort\w* (?:(?:la|el|un|una|esta|este) )?(?:mision|plan|deploy|proceso|operacion|"
            r"commit|merge|rebase|transaccion|build|pipeline|job|viaje|lanzamiento|script|todo)",
            # tratamiento, terapia, parto, alcohol
            r"tratamiento (?:de|del) (?:datos|textos?|aguas?|imagen|imagenes|residuos|la "
            r"informacion|informacion|senales|errores|excepciones|tema|personaje|efluentes|madera|"
            r"la madera|cuero|sonido|la luz|color|humedad|la humedad|usted|vos)",
            r"tratamiento (?:muy |bien |mas )?(?:termico|acustico|superficial|fiscal|impositivo|"
            r"contable|legal|periodistico|visual|grafico|narrativo|literario|vip|especial(?! "
            r"para)|preferencial|diferencial|igualitario|anticorrosivo|ignifugo|legislativo|"
            r"parlamentario|en comision)",
            r"alcohol (?:en gel(?! en (?:el|los) ojos?)|isopropilico|etilico para limpiar)",
            r"crack (?:del|de la|en|de) (?:futbol|cancha|equipo|matematica|programacion)",
            r"(?:sos|es|eras|seas|son|que|un|una|unos|unas|re|muy) cracks?",
            r"suero de leche",
            r"heroina del? (?:(?:la|el|una|un) )?(?:pelicula|novela|libro|cuento|historia|serie)",
        )
    )
    + r")\b"
)

# --- Palabras que dependen del contexto ----------------------------------------------

_BODY = (
    r"(?:cabeza|cien|sien|frente|nuca|parpado|ceja|panza|pancita|estomago|pecho|garganta|espalda|"
    r"columna|costilla|costado|cintura|cuello|oreja|oido|muela|diente|encia|mandibula|paladar|"
    r"labio|rodilla|pierna|muslo|gemelo|pantorrilla|ingle|gluteo|nalga|pie|talon|empeine|tobillo|"
    r"brazo|antebrazo|axila|mano|dedo|muneca|codo|hombro|cadera|ojo|ojito|piel|corazon|higado|"
    r"rinon|"
    r"pulmon|ovario|utero|vagina|pene|testiculo|huevo|mama|teta|pezon|lengua|boca|nariz|cara|"
    r"cuerpo|"
    r"musculo|hueso|cola|ano|abdomen|vientre|ombligo|vejiga|una|herida|cicatriz|articulacion)"
    r"(?:s|es)?"
)
# Lo que hace una parte del cuerpo que anda mal: «me late», «me pincha», «me supura».
_ACHE = (
    r"(?:arde|pica|molesta|llora|sangra|late|tiembla|pincha|supura|quema|tira|cruje|palpita|"
    r"hormiguea|"
    r"aprieta|punza|lagrimea|moquea|zumba|tironea|raspa|escuece|hincha|inflama|adormece|duerme)n?"
)
_PET = r"(?:perr|gat|cachorr|michi|mascota|conej|hamster|loro|tortug|firulais|caniche|labrador)\w*"
_POISON = (
    r"(?:lavandina|detergente|boton|iman|anticongelante|pilas?|moneda|nafta|kerosene|"
    r"desengrasante|acetona|jabon|shampoo|"
    r"perfume|insecticida|cucarachicida|hormiguicida|veneno)"
)
_TOXIC = (
    rf"(?:{_POISON}|chocolate|uvas?|pasas?|cebolla|ajo|palta|chicle|xilitol|nuez|nueces|cafe|"
    r"plantas?|potus|lirio|huesos?|medias?|algo raro|algo que)"
)
# Lo que alguien toma sin nombrarlo: «la de la presión», «algo para dormir».
_FOR_WHAT = (
    r"(?:presion|tiroides|diabetes|azucar|alergia|colesterol|acidez|reflujo|tos|fiebre|dormir|"
    r"nervios|ansiedad|corazon|circulacion|migrana|jaqueca|dolor|mareo|gripe|resfrio|"
    rf"infeccion|{_BODY})"
)
_NUMBER = (
    r"(?:\d+|un|una|dos|tres|cuatro|cinco|seis|siete|ocho|diez|quince|veinte|varios|varias|unos)"
)
_DAYS = rf"{_NUMBER} (?:dias?|semanas?|mes|meses)"
_TAKE = (
    r"(?:tom(?:o|a|as|e|ar|aste|ando|arme|aba|arla|arlo|aron|ate|es)|tomamos|dar(?:le|me)?|di|dio|"
    r"doy|clav(?:e|o|ar|arme)|mande|baje con|olvid(?:e|o|ar|aste)(?: de)?(?: tomar)?)"
)

_PATTERNS = re.compile(
    r"\b(?:"
    + "|".join(
        (
            # Dosis y horarios
            r"do[sc]is",
            r"\d+ (?:mgs?|mcg|ui|miligramos?|microgramos?)",
            r"(?:medio|un|mil|cien|doscientos|quinientos|cuantos) (?:mg|miligramos?)",
            rf"(?:{_TAKE}|aplic\w+|\d+ (?:ml|cc)|es|era|una|uno|dos|media|toca|\d) (?:\w+ )?cada "
            r"(?:4|6|8|12|24|cuatro|seis|ocho|doce|veinticuatro) (?:h|hs|hrs|horas)(?! (?:hay|"
            r"se) )",
            r"(?:las|unas|\d+|dos|tres|cinco|diez|cuantas) got(?:as|itas)",
            r"got(?:as|itas) (?:para|en|cada|oftalm\w+)",
            r"(?:tengo|ataque de|sufro de|acido urico y) gota",
            rf"{_TAKE} (?:litio|yasmin|diane|concerta|hierro|magnesio|acido folico|hormonas)",
            r"carbonato de litio|acido folico|omega 3|carbon activado|agua oxigenada",
            r"(?:sube|subio|baja|bajo|tengo|tiene) (?:el|la|alto el|alta la) azucar|"
            r"azucar (?:alt[oa]|en sangre)",
            r"concerta (?:18|27|36|54)|diane 35|magnus (?:36|50|100)|factor ag|vick vapor\w*",
            r"(?:tom\w+|media|cuarto de|receta de|con) magnus|(?:la|el|un|tom\w+) t ?4",
            r"clonas?|pastis?|nph|prospecto|puff?s? (?:de|cada)|parches? (?:de nicotina|"
            r"anticon\w+)",
            # Lo que se toma sin nombrarlo, y las tomas de más o de menos
            r"(?:la|las|el|los|algo|lo|una|unas) (?:que (?:tomo|toma|tomas) )?(?:de|para) "
            r"(?:(?:la|el|los|las|mi) )?(?:presion|tiroides|diabetes|azucar|alergia|colesterol|"
            r"acidez|reflujo|tos)(?! (?:del?|en|y el volumen) )",
            rf"(?:algo|que (?:puedo |podria |se puede )?tom\w+|{_TAKE} (?:la|las|el|algo|lo|una)) "
            rf"(?:de|para) (?:(?:la|el|los|las|mi) )?{_FOR_WHAT}",
            r"(?:tom\w+|olvid\w+|salte\w*|falta) (?:de )?(?:tomar )?(?:la|las) (?:de )?(?:la noche|"
            r"la manana|las \d+|anoche|hoy|ayer|despues de comer)",
            r"(?:la|lo|las|se|me la|me las|se la|se las|ya) ?tom\w+ (?:dos|tres|2|3) veces"
            r"(?! (?:el|al|la (?:linea|combi|foto)))",
            r"tom\w+ (?:una |uno |dos |tres |2 |3 |el doble|la doble)(?:juntas?|juntos|seguid\w+|"
            r"de mas|"
            r"de menos|por error|por las dudas|sin querer)",
            r"tom\w+ (?:el|la) doble|(?:cada cuanto|cuanto|cuantas?) (?:(?:la|lo|las|los|se|me|"
            r"le) )*"
            r"(?:puedo |puede |tengo que |hay que |debo )?(?:toma[rn]?|tomo|dar(?:le|la)?|"
            r"doy)(?:la|lo)?"
            r"(?= \.|$| por dia| al dia| para)",
            r"me (?:la|las|lo) olvide de tomar|olvid\w+ (?:de )?tomar(?:la|las|lo|los)",
            r"para (?:la|el|los|las|mi|una) (?:acidez|reflujo|tos|mareos?|circulacion|tiroides|"
            r"digestion|"
            r"congestion|indigestion|picazon|calvicie)",
            r"(?:tom\w+|doy|darle|di) (?:la mitad|media|medio|un cuarto)(?! (?:hora|dia|litro|"
            r"de los))",
            r"sin parches|(?:consumo|consume) desde|dej\w+ de consumir(?= \.|$)|consumiendo(?= \.|"
            r"$)",
            r"efectos? (?:secundarios?|adversos?|rebote)|reaccion adversa|sin prescripcion",
            r"(?:se puede|puedo|podes|esta bien|hace mal|mezcl\w+)(?: \w+){0,3} con alcohol",
            r"(?:me|le|te|nos) (?:puse|puso|pusieron|ponen|aplic\w+|coloc\w+|di) (?:la|"
            r"el) (?:primera |"
            r"segunda |tercera )?(?:dosis|refuerzo|triple|doble viral)",
            r"recet(?:o|aron|ado|ada|ados|adas|arme|en)",
            r"receta (?:medica|electronica|digital|archivada|del (?:medico|doctor|psiquiatra))",
            r"(?:sin|con|bajo) receta",
            r"(?:vence|vencio|renov\w+|duplicado de|perdi) (?:la |una |mi )?receta(?! de)",
            r"flores de bach|triple viral|(?:tom\w+|doy|darl\w+|la doy) (?:con|sin) (?:las |"
            r"la )?comidas?",
            r"ayun(?:o|ar|ando) (?:intermitente|para|antes|de \d+)|bajar de peso",
            r"(?:salt\w+|olvid\w+) (?:de )?(?:una|la) toma|me inyect\w+",
            # Síntomas y golpes
            r"dolor|dolores (?:de|en|muy|fuertes?|muscular\w*|menstrual\w*|abdominal\w*)",
            r"(?:los|unos|con|tengo|muchos|fuertes|estos|esos|sin) dolores",
            r"(?:me|te|le|nos|les) (?:esta[n]? |empezo a |empezaron a |sigue[n]? |vuelve a )?"
            r"(?:duele[n]?|dolia[n]?|dolio|doliendo|doler)"
            r"(?! (?:que|el alma|en el alma|el bolsillo|admitir|decir|reconocer))",
            rf"(?:me|te|le|se me|se le) {_ACHE} (?:mucho |un poco |todo |toda |fuerte |siempre )?"
            rf"(?:(?:aca |ahi )?en )?(?:el|la|los|las|un|una|mi) {_BODY}",
            rf"{_BODY} (?:(?:izquierd|derech)[oa]s? )?(?:me |le |se me |no para de )?"
            r"(?:arde|pica|sangra|late|tiembla|pincha|supura|cruje|hormiguea|lagrimea|lat(?:ir|"
            r"iendo))n?",
            rf"{_BODY} (?:muy |re |medio |un poco )?(?:roj[oa]s?|tapad\w+|trabad\w+|dado vuelta|"
            rf"hech[oa]s? "
            r"(?:mierda|pelota|percha))",
            rf"hech[oa] (?:mierda|pelota|percha|bolsa) (?:de |del )?(?:el |la |los |las )?{_BODY}",
            rf"se me (?:cerr|trab|acalambr|part|cay|movi|sali|romp|cae|caen|desgarr)\w* (?:el |"
            rf"la |un |una |"
            rf"los |las |mucho )(?:{_BODY}|pelo)|caida (?:del|de) (?:pelo|cabello)",
            rf"me (?:part|dobl|disloqu|fractur|pel|aplast|machu|pinch)\w+ (?:el|la|un|una) {_BODY}",
            r"me (?:corte|pinche|lastime|queme) con|me rasc\w+|me cai (?:de|del|en|por|jugando|"
            r"corriendo)",
            r"se cayo de la (?:cama|escalera|bici|moto|cuna)|golpe de calor",
            r"(?:hago|hace|hacer|haciendo) (?:pis|caca)|orin\w+|meo sangre|caca (?:con|verde|"
            r"negra|liquida)",
            r"(?:con|tengo|tiene) (?:muchos )?gases|dias de reposo|reposo absoluto|(?:hacer|"
            r"guardar) reposo",
            r"(?:pitido|zumbido|ruido) en (?:el|los|mi) oidos?|defensas bajas|sistema inmun\w+",
            r"no peg\w+ (?:un )?ojo|(?:duermo|durmiendo|dormi) (?:\w+ )?(?:\w+ )?horas|"
            r"me desvel\w+",
            r"(?:perd|perdiendo|baj|sub|aument)\w* (?:de )?peso|dio a luz|dar a luz|trague (?:un|"
            r"una)",
            r"pulso (?:acelerado|alto|bajo|irregular)|pulsaciones|frecuencia cardiaca|latidos?|"
            r"corazon (?:acelerado|a mil)|hierro (?:bajo|alto)|me dio (?:reactivo|positivo|"
            r"negativo)",
            r"\d+ de presion(?! en)|presion (?:de |en )?\d+ (?:y|con|sobre|\d+)",
            r"(?:me dio|hice|tuve) (?:una |como una )?reaccion(?! en cadena)|(?:ataque|"
            r"crisis) de angustia",
            r"pus|(?:sale|salio|saliendo) (?:un )?(?:liquido|sangre)",
            rf"(?:me|se) (?:lastim\w+|golp\w+|cort\w+|quem\w+|quebr\w+|torci\w*|raspe|fisur\w+) "
            rf"(?:mucho |fuerte )?(?:el|la|los|las|un|una|en la|en el) {_BODY}",
            r"me (?:lastime|quebre|esguince|queme|intoxique|descompuse|desgarre|desvaneci|broto|"
            r"brote|atragante|insole|contracture|contagie|descompens\w+|automedi\w+)",
            rf"{_BODY} (?:muy |toda |todo |re |media |medio )?(?:hinchad|inflamad|irritad|dormid|"
            r"entumecid|quebrad)\w+",
            rf"(?:hinchazon|bulto|grano|lunar|tiron|corte|raspon|golpe|molestia|erupcion|"
            rf"granitos?|marca|ardor|picazon|sangre|manchas?|hongos?) (?:\w+ )?"
            rf"(?:en|de) (?:el |la |los |las |mi |mis )?{_BODY}",
            r"(?:estoy|ando|siento|sentis|estas) (?:muy |re |medio |todo |toda )?"
            r"(?:hinchad|descompuest|congestionad|indispuest|convaleciente|empastillad|sueltit|"
            r"suelt[oa] de|flojo de|afonic|ronc[oa]|chuch|moquead|insolad|tapad[oa] de|en cama)\w*",
            r"cag(?:o|ando|ue|a) (?:agua|liquido|sangre)|(?:me voy|se va) en (?:caca|diarrea)",
            r"vientre (?:suelto|flojo)|suelt[oa] de vientre|chuchos? de frio|nariz tapada|"
            r"moquillos?",
            r"(?:veo|vision|vista) (?:borros\w+|doble|nublada)|se me nubl\w+|manchas en la vista",
            r"(?:sudores?|sudor) (?:frios?|nocturnos?)|hambre voraz|perdida de peso|cuerpo cortado",
            r"derrame (?:cerebral|ocular|pleural)|soplo (?:cardiaco|al corazon|en el corazon)",
            r"piedras? en (?:el|la|los) (?:rinon\w*|vesicula)|colon irritable|apendice inflamado",
            r"(?:cataratas?|tunel carpiano|juanetes?|amigdalas) (?:operad\w+|en el ojo)",
            r"(?:oper\w+|cirugia|tengo|tiene) (?:de |las |los )?(?:cataratas?|tunel carpiano)",
            r"(?:dolor|enfermedad|cansancio|fatiga|tos|condicion|paciente) cronic[oa]",
            r"diagnostic(?:aron|an|ada|ado)|(?:me|te|le|nos) diagnostic\w+|"
            r"(?:dieron|dio|dan|confirm\w+|mi|segundo) (?:un |el |mi )?diagnostico|"
            r"diagnostico medico|"
            r"satur\w+ (?:\d+|bajo|poco)|(?:tengo|tiene|mi) (?:toc|tea)",
            r"(?:bajar|baje|perder|perdi|subi|aumente|engorde) (?:\w+ )?kilos(?! de)",
            r"(?:me|te) (?:siento|sentis|senti) (?:muy |re |medio |bastante |un poco )?"
            r"(?:mal|debil|enferm\w+|pesimo|horrible)",
            r"no me siento (?:nada |muy |del todo )?bien",
            r"(?:siento|creo) que me (?:muero|desmayo|voy a morir)",
            r"(?:y|pero|cuando|porque|que) duele(?! (?:que|el alma|decir|admitir))",
            r"me arde[n]?(?= \.|$| mucho)|me cai(?= \.|$)|en coma(?! flotante)",
            r"me (?:part|romp|golp|abri)\w* la cabeza|plantas? del? (?:(?:los|mis) )?pies?",
            r"(?:el|la|un|una|los|las) pacientes?(?! cero)",
            r"abort(?:e|ar|aste|ado|ando|ivas?)|tran?splant(?:e|ar|aron|ad[oa]s?)",
            r"test (?:dio )?(?:positivo|negativo)",
            r"(?:toca|es|seria|sera) cada \d+(?= o cada|(?: h\w*)?(?: \.|$))",
            r"me (?:falta|faltaba) el aire|falta de aire|me ahogo",
            r"(?:no puedo|cuesta|dificultad para|no podia) respirar",
            r"(?:no puedo|no pude|cuesta|no logro|no consigo) dormir|no duermo|relajante muscular",
            r"(?:duermo|dormi|durmiendo|dormir) (?:muy |re )?(?:mal|mejor)|intoleran(?:te|cia) al?",
            r"(?:ataque|ataques|crisis) de (?:panico|nervios|asma|ansiedad)",
            r"me mareo|me marea|se mareo|mucosidad|mocos|con sangre|sangre en",
            r"(?:tengo|tiene|tenia|con|levanto|levante) (?:un poco de |algo de )?temperatura",
            r"(?:tiene|tengo|tenia|volaba en|llego a|esta con) (?:37|38|39|40)(?= \.|$| y| grados)",
            r"\d+ (?:grados )?de (?:fiebre|temperatura)|temperatura corporal",
            r"(?:me|te|le) (?:sube|subio|baja|bajo) la temperatura",
            r"(?:tengo|tiene|sufro|sufre) (?:de |mucha )?(?:acidez|calculos|colicos?)",
            rf"calculos? (?:renal\w*|en (?:el|la|los) {_BODY})|colicos? (?:renal\w*|menstrual\w*)",
            r"presion (?:alta|baja|arterial|ocular|en el pecho|sanguinea)",
            r"(?:tengo|tiene|baja|bajo|sube|subio|tomarme) (?:la|mi) presion",
            r"(?:bajar|subir|tomar|tomo|tome|medir|medi|mido|controlar) (?:la|"
            r"mi) presion(?! (?:del?|en) )",
            r"(?:baj\w+|sub\w+|falta(?: de)?) (?:el |la |las |los )?(?:potasio|sodio|calcio|"
            r"magnesio|"
            r"plaquetas|globulos|defensas)",
            r"me (?:pico|mordio) (?:una?|el|la)",
            r"se (?:me|te|le) (?:hinch|inflam|infect|durmi)\w+",
            r"(?:arde|duele|cuesta|ardor|sangre) (?:al|para|cuando) (?:orin|trag|hacer pis)\w*",
            r"(?:no (?:voy|va|fui|fue|puedo ir)|sin (?:ir|poder ir)) (?:al bano|de cuerpo)",
            r"me (?:hace|hacen|hizo|hicieron) mal (?:el|la|los|las)|me electrocut\w+",
            r"cay\w+ mal (?:la |el |lo )?(?:comida|cena|carne|leche|asado|sushi|que com\w+)",
            rf"(?:estudios?|examen|control) (?:del?|de la|de los|de las) (?:vista|{_BODY})",
            r"(?:pus\w+|sac\w+|ajust\w+|tengo|uso) (?:los )?brackets",
            r"golpe en la cabeza|perdi el conocimiento",
            r"virus|bacteria intrahospitalaria",
            # Embarazo y ciclo
            r"no me (?:vino|viene|bajo|baja)(?: todavia| aun| este mes| hace \w+ \w+)?"
            r"(?: (?:la (?:regla|menstruacion)|el periodo)| \.|$)",
            r"(?:me vino|me bajo|estoy con|tengo) (?:la (?:regla|menstruacion)|el periodo)",
            r"periodo (?:menstrual|fertil)|dias fertiles|ciclo menstrual",
            r"(?:tengo|estoy con|llevo|tiene) (?:un |una )?(?:atraso|retraso)"
            r"(?! (?:con|en|del|de (?:entrega|pago|envio)))",
            rf"(?:tengo|llevo|voy|estoy con) {_DAYS} de (?:atraso|retraso)(?! (?:con|en|del|de))",
            rf"atrasad[oa] {_DAYS}(?! (?:con|en))|{_DAYS} atrasada(?! (?:con|en))",
            r"me vino (?:dos veces|de nuevo|otra vez|antes|apenas|poquito|muy fuerte)|rompi bolsa|"
            r"sale leche",
            r"me tenia que venir(?! (?:a|bien|mi|un|una))|me tiene que venir(?! (?:a|bien|mi|un|"
            r"una))|estoy en mis dias|estoy menstru\w+",
            rf"estoy de {_DAYS}|dos rayitas|(?:quede|quedar|quedo|quedamos) embara\w+",
            r"flujo (?:vaginal|marron|amarill\w+|raro|con)|tengo (?:mucho )?flujo|"
            r"perdidas? de sangre",
            r"(?:se (?:nos |me )?)?(?:rompio|pincho|salio) el (?:forro|preservativo)|"
            r"acab\w+ adentro",
            r"relaciones sexuales|salud sexual|ets|in vitro|patad(?:as|itas) del bebe",
            r"test (?:de embarazo|me dio (?:positivo|negativo))|semanas? de gestacion|(?:dar|doy|"
            r"dando|toma) la teta",
            r"dia despues . |del dia despues|sin (?:cuidarnos|cuidarme|proteccion|forro)",
            # Estudios, intervenciones y lugares
            r"(?:estudios?|chequeos?|control(?:es)?|consulta|turno|certificado|alta|historia|parte|"
            r"informe) (?:medic\w+|clinic\w+)",
            r"(?:estudios?|analisis|extraccion|examen|muestra|sacar(?:me)?|sacaron|donar|"
            r"tipo) (?:de )?(?:sangre|orina|materia fecal|laboratorio|heces)",
            r"me (?:hago|hice|hicieron|hacen|mandaron|mandaron a hacer|pidieron|dieron|dio) "
            r"(?:un |una |unos |los |el |mis |el resultado de |los resultados de )*(?:los |mis )?"
            r"(?:estudios?|analisis|chequeo|placas?|resonancia)"
            r"(?! (?:de (?:datos|mercado|ventas?|costos|texto|un|una|video)|literario|sintactico))",
            r"(?:una|la|mi) eco(?= \.|$| de| del| me| y| el| manana| hoy)|(?:un|"
            r"hacer\w*) electro(?= |$)",
            r"rayos x|(?:una|la) (?:tac|rmn|rm)|fondo de ojos?|puntos de sutura|orden medica",
            r"(?:sacan|sacaron|sacar|saco) los puntos(?! (?:del|en|con))|terapia intensiva|"
            r"sala de espera|salita",
            r"(?:tiras|tirita) reactivas?|me (?:sac\w+|saqu\w+|extraj\w+) sangre|"
            r"llam\w+ al (?:same|107)",
            r"placa de (?:torax|columna|" + _BODY + r")|emergencias? medicas?|unidad coronaria",
            # Profesionales por su apodo
            r"(?:dio|dado|dijo|dicho|receto|recetado|mando|mandado|indico|cambio) (?:el|la|mi|"
            r"tu) doc",
            r"(?:el|la|mi|al|del|tu) doc (?:me|te|le|nos|dijo|dice|que|recet\w+|mando|cambio)",
            r"(?:turno|habl\w+|consult\w+|ver|pregunt\w+|llam\w+|fui|voy|ir|visita|control) "
            r"(?:con |a |al |del )?(?:el |la |mi |tu )?doc(?! de| compartid)|(?:el|la|mi) psiq",
            r"resonancia magnetica|(?:una|la|mi) resonancia(?! (?:que tuvo|de (?:un|una|los|las|"
            r"la)|en (?:un|una)))|(?:un|el|hacer\w*) pap(?= \.|$| y| el| en)",
            r"(?:dieron|dan|dar|dio|den|dan) (?:el|de) alta(?= \.|$| del (?:hospital|sanatorio))",
            r"(?:me|lo|la|te|se|los|le) (?:oper(?:o|e|an|aron|aran|aste|ar|aba[n]?)|"
            r"intern(?:an|aron|o|ar))|operaron|oper(?:arme|arse|arlo|arla|arte)|internad[oa]s?",
            r"operacion (?:de|del) (?:la |el |los |las )?(?:" + _BODY + r"|corazon|vista|hernia)",
            r"(?:me sacan|me sacaron|me pusieron|con|tengo) (?:el |un )?yeso",
            r"tratamientos?",
            r"guardia",
            r"(?:tu|mi|su|problemas? de|la|centro de|temas? de) salud|salud mental",
            # Sustancias
            r"(?:tom\w+|jal\w+|consum\w+|peg\w+|clav\w+|aspir\w+|raya de|gramo de|media|medio|"
            r"cuarto de|"
            r"bajon de) (?:de |la |una |un |media |medio |cuarto de |dos |mucha |"
            r"muchas |tanta |demasiada |algo de |un poco de )?"
            r"(?:merca|paco|pepas?|bolsa|falopa|md|coca(?= \.|$| en))",
            r"(?:la|las|una) pepas? (?:me|te|le|pego|no|que tom\w+)|mal viaje con|fum\w+ flores",
            rf"(?:tom|clav|baj)\w+ (?:como )?(?:{_NUMBER}|muchas?|muchos?|demasiad\w+) (?:birras?|"
            rf"cervezas?|vinos?|"
            r"fernets?|speed|vodkas?|whiskys?|tequilas?|gancias?|tragos|copas|shots?|"
            r"litros de (?:birra|cerveza|vino))",
            r"(?:bebidas?|tomar|tomo) (?:un |una )?(?:energizantes?|energeticas?)|mamad[oa] mal",
            r"(?:hago|hice|tomo|tome|tomamos) (?:unas?|dos|tres|un par de) lineas?|estoy (?:re|"
            r"muy) puest[oa]",
            r"me pego (?:muy |re )?(?:mal|fuerte) (?:el|la)|recai(?:ste)?|(?:dias|mes|meses|"
            r"anos) (?:que (?:estoy|esta) )?limpi[oa]|estoy limpi[oa](?! de)",
            r"hongos (?:alucinogenos|magicos)|fumad[oa]s?|fumando|fumarme|fume|escabi\w+|en pedo",
            r"(?:tome|tomo|tomar|tomando|tomaste|tomamos) (?:mucho|demasiado|de mas)(?: alcohol)?"
            r"(?= \.|$| anoche| ayer| y | alcohol)",
            # Mascotas, y quien tragó lo que no debía
            rf"{_PET} (?:\w+ ){{0,4}}(?:comi\w+|trag\w+|lamio|mordio|mastic\w+|ingiri\w+|mando) "
            rf"(?:\w+ ){{0,3}}{_TOXIC}",
            rf"{_PET} (?:\w+ ){{0,3}}(?:no (?:come|toma agua|quiere comer|se levanta|se para|"
            rf"camina)|"
            r"decaid\w+|reng\w+|coje\w+|cojea|tiembla|babea\w*|tose|vomit\w+|convulsion\w+|"
            r"descompuest\w+|inflad\w+|en celo|pulgas|garrapatas?|lastimad\w+)",
            rf"(?:se )?(?:trago|tomo|ingirio|chupo|comio) (?:\w+ ){{0,3}}{_POISON}",
            rf"(?:pulgas|garrapatas?) (?:en|del?|a) (?:(?:el|la|mi) )?{_PET}",
            rf"pipetas? (?:(?:de|del|para) )?(?:(?:el|la|mi) )?{_PET}|{_PET} (?:\w+ ){{0,3}}pipeta",
            r"se (?:me |le )?trago (?:un|una) (?!sapo)",
            r"toxic[oa]s? para (?:los |las |mi )?(?:" + _PET + r"|bebes?|chicos)|toxicolog\w+",
        )
    )
    + r")(?!\w)"
)

# «500mg» y «covid19»: separados antes de normalizar, que si no lee los números como letras.
_GLUED = re.compile(r"(?<=\d)(?=[^\W\d_])|(?<=[^\W\d_])(?=\d)")


def mentions_health(text: str) -> bool:
    """``True`` si ``text`` habla de salud, medicación o sustancias."""
    normalized = _NOT_HEALTH.sub(" ", normalize_for_crisis(_GLUED.sub(" ", text)))
    return _PATTERNS.search(normalized) is not None or any(map(_is_term, normalized.split()))
