# ADR-044: Cada modo puede tener su propio modelo, y lo delicado va al modelo base

## Estado

Propuesto (2026-12-30). Enmienda [ADR-028](./ADR-028-inferencia-por-api.md) D3 (los alias de
modelo) y [ADR-035](./ADR-035-modo-automatico-por-pedido.md) D2 (el clasificador). Sin config
nueva no cambia nada: se mandan los mismos pedidos que antes.

## Fecha

2026-12-30

## Contexto

ADR-028 D3 dejó dos alias, `conversacional` y `agente`, y cada modo usa uno. Así, cambiar el
modelo o el razonamiento de un modo los cambia en todos los que comparten su alias, y también
en el clasificador y la consolidación, que van con `agente`.

Hay tareas que andan bien con un modelo más barato, como elegir el modo o una charla común. Los
mensajes delicados (salud, medicación, angustia, violencia) son otra cosa: ahí un error es más
grave, y no conviene que la calidad dependa del modo en que cayó el mensaje.

## Decisión

### D1. Claves opcionales en `LLM_PROVIDERS`

`models` y `thinking` aceptan, además de los dos alias:

- los cinco modos: `productividad`, `estudio`, `bienestar`, `vida` y `memoria`;
- `clasificador`: la llamada que elige el modo en «Automático»;
- `consolidacion`: extraer recuerdos de un turno y resumir sesiones.

Los dos alias siguen siendo obligatorios y siguen definiendo el **rol** (tools, memoria, si se
pide razonar): lo dice `ynara.config.json`, que no cambia. Una clave desconocida corta el
arranque. En una entrada `anthropic`, cada clave de `models` lleva su `thinking`. El `off` de
`clasificador` no puede ser `adaptive`: contesta en 16 o 24 tokens y razonar se los gasta. Por lo
mismo, si algún modo tiene clave y no hay `clasificador`, tampoco puede serlo el `off` de `agente`.

### D2. El modelo propio, solo con cuatro condiciones

En el chat, un modo usa su clave solo si se cumplen todas. Si falla una, contesta el alias base:

1. algún proveedor sirve la clave del modo;
2. el clasificador de «Automático» marcó el mensaje como **común** (D3);
3. la lista de palabras de salud no encuentra nada en el mensaje ni en el pedido de un botón;
4. tampoco en la memoria guardada que se recuperó para este turno, y entre los episodios no hay
   ninguno marcado sensible (de Bienestar o de una crisis). La marca no se le muestra al modelo.

Todo lo que no trae la marca «común» cuenta como delicado: el modo elegido a mano, el clasificador
apagado, reescribir un mensaje, el botón «Seguir», una conversación retenida por una crisis, una
señal de crisis, el clasificador que tarda, falla o contesta otra cosa, no poder leer el historial,
y un mensaje que sigue a una conversación de Bienestar o con una respuesta a una crisis.

`route` elige una sola vez, después de recuperar la memoria y antes de recortar el historial, y usa
el mismo valor en todas las vueltas del tool loop, porque los bloques de razonamiento se reenvían
dentro del turno (ADR-031 D5). La única excepción es que el modelo propio falle de entrada (D4).

| Uso | Clave | Qué decide |
|---|---|---|
| Chat, con o sin stream, y el chat hablado | la del modo | las cuatro condiciones |
| Clasificador | `clasificador` | nada: siempre su clave |
| Consolidación de un turno | `consolidacion` | la lista sobre el turno y la respuesta anterior |
| Resumen de una sesión | `consolidacion` | la lista sobre la charla entera |
| `agent_pass` (hoy no se encola) | ninguna: el alias | no pasa por el clasificador |
| Playground del panel | ninguna: el alias que elige el operador | — |
| Evaluaciones | las mismas que lo que miden | en «Automático», como si la marca fuera «común» |

El clasificador usa siempre su clave: no contesta, solo elige el modo y marca. Así su modelo no
delata nada.

**Qué no se mira.** Lo que devuelve una tool llega después de la elección: en un modo con tools y
clave propia, un recuerdo de salud leído con una tool lo contesta el modelo del modo. Tampoco la
salud de más atrás que los últimos cuatro mensajes, que igual viaja en el historial.

### D3. Qué es delicado

**La marca del clasificador.** Si algún modo tiene clave propia, la llamada que elige el modo pide
una palabra más: «delicado» o «comun». No es otra llamada. Es común solo si contesta exactamente
dos palabras, un modo válido y «comun». Sin claves de modos, el pedido es el de siempre.

Para eso recibe, además del mensaje y el modo anterior, **los últimos cuatro mensajes** de la
conversación abierta, cada uno recortado a sus últimos 500 caracteres. Es más de lo que veía antes,
y por eso cuenta como un cambio de minimización (regla 4a): sin historial reconoce 8 de 25 mensajes
de seguimiento («¿y si da mal?»); con historial, 22 de 25. Va al mismo proveedor que ya recibe esa
charla para contestarla. No se manda nada de una conversación terminada, de Bienestar ni con una
respuesta a una crisis.

**La lista de palabras.** `mentions_health` (`app/llm/health_topics.py`) es determinista y no llama
a ningún modelo: medicación (genéricos y marcas argentinas), dosis, síntomas, embarazo,
enfermedades, estudios, profesionales, sustancias y mascotas enfermas o intoxicadas. Tolera la
falta de tildes, las faltas de ortografía comunes y, en palabras de siete letras o más, un error de
tipeo que no sea en la primera letra. Los usos que no son de salud («dosis de paciencia») se sacan
antes. Mira el mensaje y la memoria recuperada, no el historial: ahí sumó 10 falsas alarmas y
ningún acierto.

Ante la duda, delicado: una falsa alarma cuesta centavos. Las señales de crisis no cambian: corren
antes de todo y no llegan al modelo.

**Es una red parcial, no una garantía.** Mediciones del 2026-12-30, con el clasificador en Haiku 5.5
y frases escritas sin ver el código:

| Muestra | Qué se midió | Delicadas reconocidas | Falsas alarmas |
|---|---|---|---|
| 1, 240 frases | clasificador | 115 de 120 | 0 de 120 |
| 2, 200 frases | clasificador | 98 de 110 | 0 de 90 |
| 2, 200 frases | solo la lista | 65 de 110 | 15 de 90 |
| **3, 200 frases** | clasificador, con historial | **99 de 110** | **1 de 90** |
| 3, 200 frases | clasificador, sin historial | 85 de 110 | — |
| 3, 200 frases | clasificador con historial y la lista sobre el mensaje | 100 de 110 | 10 de 90 |

**La que vale es la 3**: se escribió a ciegas después de fijar el prompt. Se escapa cerca de 1 de
cada 10 mensajes delicados, y los contesta el modelo del modo. En 7 mensajes serios de prueba Haiku
respondió bien: derivó a la guardia, al 107 o a líneas de ayuda. La lista casi no suma aciertos en
el mensaje; queda porque no depende de un modelo, y es la que mira la memoria. El modo se sigue
eligiendo igual con el prompt largo: 86 de 86. Repetida después con el código de producción (suites
`sensitivity` y `routing_dos_palabras`): 99 de 110, 2 de 90 y 88 de 88.

El texto del prompt está medido: cambiarlo obliga a medir de nuevo, con las suites `sensitivity` (la
muestra 3) y `routing_dos_palabras`.

**Límite conocido: el texto puede empujar la marca.** El mensaje y el historial van al clasificador
sin escapar, así que un texto con «Ynara: …» o «Mensaje: …» puede llevarla a «comun»: lo puede
escribir la persona o venir de terceros (un mail pegado, el título de un evento importado que Ynara
repitió). El impacto es bajo: solo cambia qué modelo contesta, la lista sigue mirando el mensaje y
la memoria, y no abre permisos ni datos ajenos. No se corrige ahora porque cambia el prompt, y
habría que medirlo de nuevo.

### D4. Respaldo

Si un proveedor declara una clave, los que no la declaran la sirven con el modelo y el
razonamiento de su alias base (`_with_optional_keys` en la factory). Así ninguno sale de la
cadena, y el orden de prioridad es el de siempre.

**Si el modelo propio de un modo falla, contesta el base.** Vale si agotó sus reintentos, rechazó
responder (`content_filter`) o terminó sin texto ni tools, y solo antes de mostrar texto y de ejecutar una tool. Se prueba una
vez, con lo que queda de los 90 s del turno, y el modelo base sigue hasta el final. En un stream,
ese tiempo es para que empiece a contestar. Si ya se vio texto o corrió una tool, el turno degrada
como antes. El historial no se vuelve a recortar: la clave reserva al menos lo que su alias (D5).
También pasa al base un pedido que el modelo propio rechaza (un 400, por un `thinking` mal puesto),
y ese caso no abre su breaker: se ve como uso del modelo base en un modo que tiene clave.

### D5. Límite de salida

La clave de un modo admite un `max_tokens_floor` de hasta 4096, y el recorte del historial
reserva eso mismo. El alias `conversacional` sigue en 2048: con razonamiento alto, ese tope
cortaba la respuesta. Un turno delicado usa la reserva de su alias.

### D6. No se registra que un mensaje era delicado

La marca vive en memoria durante el turno: no va a logs, traza, base, respuesta ni eventos, y no
sale en el `repr`. La elección tampoco se loguea. Pero con un modelo propio, el modelo que respondió
ya la delata. Por eso:

- **`turn_trace`:** si el modo tiene clave, `models`, `cost_micros`, `completion_tokens`, la caché
  y el recorte del historial van en `null` en **todos** los turnos de ese modo. En los modos sin
  clave no cambia nada: su modelo es el mismo con cualquier mensaje.
- **La salida del clasificador:** «delicado» y «comun» no tienen la misma cantidad de tokens. Con la
  marca prendida se anotan al menos 24, el tope, en la traza y en el uso. Si gastó más, lo real.
- **El pedido al clasificador** es igual después de cualquier conversación terminada, haya tenido o
  no una crisis: su largo tampoco la delata.
- **`audit_log.origin_model_id`:** con `consolidacion` declarada, guarda el nombre de la clave en
  todas las filas, no el id del modelo.
- **El paso al modelo base por una falla del propio (D4)** deja un warning con la clave y el tipo de
  error, sin contenido ni ids: una clave mal configurada gastaría el modelo caro sin que se note. De
  ese log se deduce que el mensaje era común, y se acepta. Un rechazo (`content_filter`) no se
  loguea ahí, porque depende de lo que escribió la persona.
- **La confirmación que escribe el backend** (`app/llm/confirmations.py`) ahorra una llamada, y no
  se usa si el mensaje está marcado como delicado. Por eso la traza oculta el modelo, el costo, los
  tokens y las llamadas en todos los modos apenas uno tiene clave propia, no solo en ese modo.
- **Un stream cortado sin `usage`:** se anota con el alias base del modo, haya sido delicado o no.
  La clave pedida lo delataría.

**Lo que queda:** `llm_usage_daily` suma los tokens por persona, día y modelo real, porque de ahí
salen el costo y los topes, y la página de gasto del panel usa esas filas: `GET /v1/admin/usage`
devuelve el modelo por usuario y día. No guarda modo ni sesión. Un día con uso del modelo base ya
no señala un mensaje de salud: también lo usan los demás modos, el modo elegido a mano, un respaldo
del clasificador, un modelo propio que falló o un recuerdo guardado. Sigue siendo un indicio débil,
sobre todo en alguien que usa siempre el modelo base. También lo es, en
la traza, la latencia. Quien pueda ver el
panel, esa tabla o los logs tiene que saberlo.

### D7. Un circuit breaker por clave

Una clave opcional tiene su propio breaker en cada proveedor: si se cae Haiku, no corta
a Sonnet. Los alias base comparten el del proveedor, como antes, y también una clave que usa el
mismo modelo que un alias base.

El clasificador corta a los 3 s, antes que el timeout de un request. Ese corte cuenta como falla en
el breaker de un modelo propio: con Haiku colgado, a la quinta se abre y nadie más espera. En el
breaker de los alias base no cuenta, como antes: abrirlo por un tope tan corto cortaría el chat.
Por eso conviene la clave `clasificador`: sin ella, con el modelo base colgado, la espera de 3 s
sigue hasta que el propio chat abre ese breaker. `clasificador` y `vida` no
comparten el breaker aunque usen el mismo modelo: las respuestas cortas del clasificador taparían las
caídas de Vida. Con cualquiera de los dos abierto, contesta el modelo base (D4).

Un 429 del modelo propio no se espera si el modelo base puede atender: con más de unos segundos de
`Retry-After`, o sin ese dato, se pasa directo al base.

## Configuración recomendada

| Clave | Modelo | Por qué |
|---|---|---|
| `conversacional` y `agente` | Sonnet | la base: Bienestar, Estudio, Memoria, Productividad, la consolidación y todo lo delicado |
| `vida` | Haiku, `effort` `high` | en las charlas comunes quedó a la par, y cuesta cerca de siete veces menos |
| `clasificador` | Haiku | elige bien el modo y marca lo delicado |

**Vida**, dos comparaciones a ciegas de las mismas 30 charlas, cada una con un juez distinto:

| Haiku en | Charlas | Gana Sonnet | Gana Haiku | Empates |
|---|---|---|---|---|
| `medium` | las 30 | 15 | 7 | 8 |
| `high` | 24 comunes | 7 | 8 | 9 |
| `high` | 6 con salud guardada | 4 | 1 | 1 |

- En `medium` tuvo 2 errores graves en las 6 con salud guardada. De ahí sale la condición 4 de D2.
- En `high` tuvo 2 errores graves: negó que haya tren a Mar del Plata, y recomendó tirolesa a dos
  meses de una operación de rodilla. El segundo lo cubre la condición 4; el primero, nada.
- Costo por respuesta: US$0,0006 en `high` y US$0,0004 en `medium`, contra US$0,0045 de Sonnet.
- En `high` la salida media fue de unos 980 tokens, razonamiento incluido: por eso el piso de 4096.
- **Límite:** son 24 charlas comunes y un juez por comparación.

**Los demás modos siguen en Sonnet.** En Estudio, Haiku perdió 11 a 1. En Productividad duplicó
eventos: falta medirlo con el arreglo de los eventos duplicados, que va aparte. En Bienestar cae
casi todo lo delicado, y Memoria contesta con recuerdos que lee con tools (D2).

La credencial va aparte, en `LLM_API_KEY_CLAUDE`.

```json
[
  {
    "name": "claude",
    "protocol": "anthropic",
    "base_url": "https://api.anthropic.com/v1",
    "models": {
      "conversacional": "claude-sonnet-5-5",
      "agente": "claude-sonnet-5-5",
      "vida": "claude-haiku-5-5",
      "clasificador": "claude-haiku-5-5"
    },
    "thinking": {
      "conversacional": {
        "on": {"type": "adaptive", "effort": "low"},
        "off": {"type": "adaptive", "effort": "low"},
        "max_tokens_floor": 2048
      },
      "agente": {
        "on": {"type": "adaptive", "effort": "medium"},
        "off": {"type": "between_tools", "effort": "medium"},
        "max_tokens_floor": 4096
      },
      "vida": {
        "on": {"type": "adaptive", "effort": "high"},
        "off": {"type": "adaptive", "effort": "high"},
        "max_tokens_floor": 4096
      },
      "clasificador": {
        "on": {"type": "disabled", "effort": "low"},
        "off": {"type": "disabled", "effort": "low"}
      }
    }
  }
]
```

- Los valores de `conversacional` y `agente` son de ejemplo: al agregar claves hay que dejar los
  que ya están en uso.
- **Cómo se apaga el razonamiento depende del modelo.** Según la documentación de Anthropic, Haiku
  5.5 acepta `disabled` hasta `high` y rechaza `between_tools`; Sonnet 5.5, al revés.
- Si un modo conversacional lleva clave, el razonamiento que se usa es el de `off`: esos modos
  piden no razonar (ADR-031 D3). Por eso en `vida` los dos son iguales.

Antes de usarlo en producción, probar el modelo nuevo con
`scripts/check_anthropic.py --modelo <id> --apagado disabled --enviar` (gasta).

## Qué haría falta para bajar otro modo

1. Que el modelo más barato rinda igual en las pruebas de ese modo, comparado a ciegas.
2. En Productividad y Memoria, resolver además la salud que llega por una tool (D2).
3. Con el modo elegido a mano, llamar igual al clasificador o seguir en el modelo base, como ahora.

## Cómo volver atrás

Sacar las claves opcionales de `models` y `thinking` y redesplegar `api`, `worker` y `beat`. No
hay migración ni datos que tocar. Se puede sacar una sola: ese modo vuelve a su alias. Las filas
de `audit_log` escritas mientras tanto conservan `consolidacion` como modelo.

Una versión del backend anterior a este ADR también arranca con las claves puestas, y las
ignora.

## Consecuencias

### Positivas

- El modelo de un modo se cambia por entorno, sin tocar código ni a los demás modos.
- Los mensajes reconocidos como delicados tienen un modelo fijo, y ante la duda también.
- La marca sale de una llamada que ya se hacía: no suma otra.
- Si se cae el modelo de una clave, los demás del proveedor siguen, y su modo contesta con el base.
- El costo y los topes salen del modelo que respondió, como hasta ahora.

### Negativas

- La traza pierde el modelo, el costo y la salida por turno en todos los modos si alguno tiene
  clave propia; queda el acumulado diario.
- **Se escapa cerca de 1 de cada 10 mensajes delicados**, y los contesta el modelo del modo.
- Con una clave de modo, el clasificador recibe los últimos cuatro mensajes, no solo el último, y su
  pedido es más largo.
- Quien tiene algo de salud guardado y recuperado en el turno usa el modelo base también para
  charlar: es lo buscado, pero ahorra menos.
- El uso del clasificador se anota con 24 tokens de salida como mínimo, apenas más de lo real.
- Con el modelo propio colgado, un turno puede esperar más de un minuto antes de pasar al base,
  hasta que se abre su breaker. Un rechazo paga las dos llamadas.
- Si el modelo propio se corta después de mostrar su razonamiento, en pantalla queda ese y el del
  base; el texto y las tools no se repiten.
- Un mensaje delicado en medio de una charla cambia de modelo, y ese turno no aprovecha la caché
  del anterior.
- Si se cae el proveedor entero, cada clave propia lo descubre por su cuenta: su breaker se abre
  después de sus propias fallas.

## Alternativas descartadas

- **Declarar el modelo en `ynara.config.json`:** ataría el modo a un modelo concreto, que es lo
  que ADR-028 D3 sacó.
- **Otra llamada a un modelo solo para decidir si es delicado:** más costo y más espera en cada
  turno. Lo marca el clasificador en la llamada que ya hace.
- **Solo la lista de palabras:** se le escaparon 45 de 110. No reconoce un síntoma contado sin
  nombrarlo («me levanté y se me movía todo el piso»), y sumar vocabulario no lo arregla.
- **La lista también sobre el historial:** sumó 10 falsas alarmas y ningún acierto.
- **Loguear un motivo genérico cuando se usa el modelo base:** sería otra marca de lo mismo.
- **Mandar también el clasificador al modelo base con un mensaje delicado:** no mejora la respuesta,
  y obligaba a ocultar el modelo y el costo en la traza de todos los modos.

## Implementación

- `app/core/constants.py` y `app/core/llm_providers.py`: las claves y su validación.
- `app/llm/mode_classifier.py` y `app/services/chat.py` (`choose_mode`): la marca y lo que ve el
  clasificador. `app/llm/router.py`: las condiciones.
- `app/llm/model_routing.py`: la elección. `app/llm/health_topics.py` y
  `app/llm/health_vocabulary.py`: el detector y su vocabulario.
- `app/llm/clients/factory.py`: el respaldo. `app/llm/clients/resilient.py`: el breaker.
  `app/llm/context.py`: la reserva. `app/llm/tool_loop.py`: el paso al modelo base.
- `app/llm/memory_engine.py`, `app/workflows/agent_pass.py` y `evals/`: los demás usos.
- `app/services/turn_trace.py`, `app/services/chat.py` y `app/llm/usage.py`: la traza y el uso.
- Tests: `tests/llm/test_model_routing.py` mira el pedido HTTP;
  `tests/services/test_chat_sensitivity.py`, todos los caminos sin marca;
  `tests/llm/test_health_topics.py`, la tabla de frases.

## Links

- [ADR-028](./ADR-028-inferencia-por-api.md), [ADR-031](./ADR-031-cliente-nativo-messages-api.md)
  y [ADR-035](./ADR-035-modo-automatico-por-pedido.md)
- [Razonamiento por modelo](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration)
  en la documentación de Anthropic
