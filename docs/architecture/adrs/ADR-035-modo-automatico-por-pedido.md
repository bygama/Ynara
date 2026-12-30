# ADR-035: El modo automático se pide por mensaje y cada modo sigue en su conversación

## Estado

Aceptado — enmendado por [ADR-038](./ADR-038-automatico-sigue-el-hilo.md) en D3 y D5 de ADR-035 (2026-12-08, dueño del producto). Va detrás de `MODE_CLASSIFIER_ENABLED`, prendida por defecto desde la nota de D7. D4 tiene una nota del 2026-12-08 sobre la memoria que lee Vida.

> Nota: ADR-038 cambia D3 y D5 de ADR-035. Con `auto`, una conversación abierta que tuvo
> una respuesta a una crisis sigue en su modo hasta terminar (D3 de ADR-035), y un cambio
> de modo lleva los últimos 3 intercambios de la sesión anterior, salvo desde o hacia
> Bienestar o desde una conversación con una crisis (D5 de ADR-035).

> Nota: [ADR-044](./ADR-044-un-modelo-por-modo.md) (propuesto, 2026-12-30) enmienda D2: si un
> proveedor declara la clave `clasificador`, el clasificador usa siempre ese modelo y no el
> alias `agente`, también con un mensaje delicado. Su `off` no puede ser `adaptive`. Si algún
> modo tiene un modelo propio, además marca si el mensaje es delicado: responde dos palabras, con
> 24 tokens, y recibe los últimos cuatro mensajes de la conversación abierta.

Enmienda [ADR-030](./ADR-030-el-modo-se-decide-por-mensaje.md) D2, D4 y D7. D8 sigue
como está: el clasificador va detrás de una opción (D7 de este ADR), prendida por defecto desde la nota de D7.
D1, D3, D5 y D6 de ADR-030 siguen como están y sin implementar.

## Fecha

2026-12-08

## Contexto

Decisión de producto: la persona ya no elige un modo antes de escribir. El backend elige
el modo de cada mensaje y la web muestra, debajo de la respuesta, un chip con el modo que
respondió, que la persona puede cambiar. Elegir a mano tiene que seguir funcionando.

ADR-030 ya decidió que el modo lo propone un clasificador corto con el alias
`conversacional`, pero con reglas que esta decisión cambia: el clasificador solo sugiere
cuando duda, nunca entra ni sale de Bienestar solo, una crisis se queda en el modo vigente
y el modo viaja antes del primer evento del stream. También pone todo detrás de una opción
apagada hasta medirlo (D8), y eso se mantiene.
Además, su D1 (una conversación que mezcla modos) pide migraciones sobre
`conversation_turns` y la memoria semántica (D6) que no están hechas.

Lo que hay hoy en el código:

- `sessions.mode` es el modo de toda la conversación; un mensaje con otro modo sobre una
  sesión abierta da 409.
- `conversation_turns` no guarda el modo de cada turno.
- La marca de sensible del resumen episódico depende de `sessions.mode == bienestar` o de
  un turno del protocolo de crisis (ADR-030 D6, ya implementado para la crisis).
- `app/llm/crisis/` detecta por patrones las señales de crisis y responde el protocolo
  fijo en los cinco modos, sin modelo.

## Decisión

### D1 — `mode: "auto"` en el pedido

`POST /v1/chat` y `POST /v1/chat/stream` aceptan `mode: "auto"` además de los cinco modos.
Un modo explícito manda: no se clasifica, igual que hoy. Un cliente que no manda `auto`
nunca pasa por el clasificador. Así se cumple lo de ADR-030 D1 «el pedido dice de forma
explícita cuándo el modo lo eligió la persona» sin campos nuevos.

La respuesta de `/v1/chat` y el evento `done` de `/v1/chat/stream` llevan `mode`: el modo
que respondió, se haya pedido explícito o `auto`. Es un campo nuevo; un cliente que no lo
lee no cambia.

### D2 — El clasificador

Vive en `app/llm/mode_classifier.py` y llama al modelo por el mismo cliente que el chat
(sin HTTP nuevo fuera de `clients/providers/`, regla 4b):

- Alias `agente`, sin razonamiento (`thinking=False`), `max_tokens=16`, `temperature=0`. No
  `conversacional`: su `off` es razonamiento adaptativo (ADR-031 D3) y a veces razona y se
  pasa del tope. El `off` de `agente` es `between_tools`: sin tools no razona. No manda tools.
  Supone esa config (`.env.example`): con un `off` `adaptive`, o con el protocolo `openai` y
  un modelo de `agente` que razona, el clasificador vuelve a caer al respaldo por tiempo o
  por respuesta inválida (#618).
- Recibe el mensaje y, si la conversación ya tiene modo, ese modo como pista, para que una
  continuación corta («¿y eso?») no cambie de modo. Sin historial.
- Responde solo el id del modo. Cualquier otra cosa es inválida.
- Tope de 3 s sobre toda la llamada, reintentos del cliente incluidos.
- Si falla, se pasa del tope, degrada o responde algo inválido: el modo de la
  conversación y, si no hay, Vida (D4). El turno nunca falla por el clasificador.
- Sus tokens cuentan en el tope diario del usuario, como cualquier llamada del turno.

Lo que propone el clasificador se aplica tal cual, Bienestar incluido: no hay
sugerencias. Corregirlo es de la persona, con el chip. Reemplaza la tabla de D2 de
ADR-030.

### D3 — Una crisis va a Bienestar

Antes del clasificador corre `detect_crisis` (`app/llm/crisis/`), determinista y sin
modelo. Con señal, el modo es Bienestar sin llamar al clasificador, y el turno es el
protocolo de crisis de siempre. El prompt del clasificador además manda a Bienestar
cualquier señal de malestar que los patrones no ven.

Reemplaza D7 de ADR-030 para los pedidos `auto` («una crisis no se enruta»): el protocolo
ya vale en los cinco modos, pero los turnos siguientes de una persona en crisis tienen
que seguir en Bienestar, que es el modo con el tono y la marca de sensible que
corresponden. Con un modo explícito la crisis sigue como hoy, en el modo de la sesión. La
etiqueta de crisis sigue sin viajar ni quedar en logs: el clasificador no loguea nada
cuando corta por la detección.

### D4 — Vida por defecto

Si no hay modo previo y el clasificador no respondió algo válido, responde Vida:

- Usa el alias `conversacional`: barato y sin tools, así un modo elegido a ciegas no
  ejecuta acciones ni escribe memoria.
- Es la charla general: el tono que menos desentona con un mensaje cualquiera.
- Lee solo la memoria procedural: lo mínimo que va al proveedor (regla 4a).

Se descartó Bienestar, que marcaría como sensible una charla común y la retendría menos,
y Productividad, que llama tools y consolida memoria sobre una adivinanza.

> **Nota post-aprobación — Aceptado (2026-12-08, dueño del producto):** Vida lee la memoria
> procedural y la semántica. Una recomendación necesita hechos («vive en Palermo», «es
> vegetariana»), no solo preferencias. La semántica la escriben los modos del alias
> `agente` y el seed del onboarding (ADR-026), así que no trae turnos de Bienestar. El
> tercer punto de arriba deja de valer;
> los otros dos siguen y alcanzan para que Vida sea el modo por defecto.

> **Nota post-aprobación — Aceptado (2026-12-30, dueño del producto):** Vida lee también los
> resúmenes de charlas anteriores (episódica), sin los sensibles: los de Bienestar y los de
> una charla con una crisis. Lo que se cuenta en Vida solo se guarda como hecho si se pide o si se acepta la oferta de recordarlo,
> así que sin los resúmenes Vida no recordaba lo que le habían contado. En una prueba con
> datos inventados, sin nada a mano usó el dato en 0 de 9 respuestas y con el resumen, en
> 12 de 12. No se guarda nada nuevo.
>
> El filtro depende de la marca `is_sensitive`. No la llevan una crisis anterior a esa marca
> (2026-11-30), un malestar contado fuera de Bienestar sin llegar a crisis, ni el resumen de
> una charla de otro modo que retomó algo sensible (límite ya aceptado en
> [ADR-030](./ADR-030-el-modo-se-decide-por-mensaje.md)).

> **Nota post-aprobación — Aceptado (2026-12-30, dueño del producto):** los cuatro modos que
> leen resúmenes (Productividad, Estudio, Vida y Memoria) reciben hasta 8 por mensaje; antes
> eran 3. Productividad, Estudio y Memoria leen también los sensibles, así que pueden recibir
> más de esos. Con 308 resúmenes inventados, el que hacía falta entró entre los 3 primeros en
> 16 de 24 preguntas y entre los 8 primeros en 20; con 10, también en 20. El tope de tokens
> del bloque de memoria no cambia.

### D5 — Un cambio de modo abre otra conversación

Sin migración, cada sesión sigue teniendo un solo modo. Con `auto`, si el modo elegido no
es el de la sesión abierta, el turno abre una sesión nueva en ese modo en vez del 409, y
el cliente adopta el `session_id` de la respuesta, como ya hace con una sesión vencida. La
anterior la cierra el cierre por inactividad, que encola su resumen. Con un modo
explícito distinto al de la sesión abierta, sigue el 409.

Así la marca de sensible y el resumen episódico siguen siendo correctos: lo que se dijo
en Bienestar queda en una sesión de Bienestar y no lo consolida un modo de acción. El
costo es el hilo: el modelo no ve los turnos de la conversación anterior. ADR-030 D1 y D5
(una conversación con varios modos) siguen siendo el camino para no perderlo, con sus
migraciones y su aprobación.

### D6 — Logs y costo

El clasificador loguea solo el modo elegido, si cayó al respaldo y por qué (enum) y la
latencia. Nunca el texto (regla 4a).

Con el clasificador prendido (D7), cada mensaje `auto` sin señal de crisis suma una
llamada corta al alias `agente`: unos cientos de tokens de entrada (el prompt fijo más el mensaje) y
menos de 16 de salida, y hasta 3 s antes de empezar a responder.

### D7 — El clasificador va detrás de una opción apagada

Como pide ADR-030 D8, el clasificador entra detrás de `MODE_CLASSIFIER_ENABLED`, apagada
por defecto:

- **Apagada**, no se clasifica nada ni se llama al modelo para elegir: un pedido `auto`
  responde con el modo de la sesión del `session_id` (aunque esté cerrada o vencida: el
  turno abre otra en ese modo) o, sin sesión, con Vida (D4). La respuesta dice cuál en
  `mode`. Un pedido `auto` sigue siendo válido: un cliente que lo manda no se rompe.
- **La crisis no depende de la opción.** `detect_crisis` es por patrones, determinista y
  sin costo; no es el clasificador. Con señal, un pedido `auto` va a Bienestar (D3) con la
  opción prendida o apagada, y los turnos siguientes con ese `session_id` siguen en
  Bienestar porque es el modo de su sesión. Apagarla no le quita a una persona en crisis
  el modo que le corresponde.
- **Prendida**, rige D2: clasifica cada mensaje `auto` sin señal de crisis.
- `GET /v1/modes` dice si está prendida (`auto_mode_enabled`), para que el cliente
  ofrezca «Automático» solo entonces.
- **Activarla** es un cambio de configuración de producción, después de medir la suite
  de enrutamiento de `apps/backend/evals/` contra cada proveedor (ADR-030 D8), y lo
  decide quien responde por el producto.

> **Nota post-aprobación (2026-12-08, dueño del producto):** el chat está siempre en
> «Automático», así que la opción pasa a estar **prendida por defecto**. Medición previa:
> la suite `routing` (86 casos × 3 corridas, `claude-sonnet-5-5`) aprobó 254 de 258
> (98,5 %), con latencia p50 673 ms y p95 1110 ms. Dos llamadas razonaron y pasaron el
> tope de 3 s, y cayeron al modo previo (issue #618). Apagarla sigue siendo un cambio de
> configuración.

## Relación con ADR-030

- **D2:** el clasificador propone y se aplica; no hay sugerencias ni regla especial para
  Bienestar.
- **D4:** el modo viaja en el `done`, no antes del primer evento de contenido. El stream
  ya se emite con el turno completo (ADR-024) y el chip va debajo de la respuesta.
- **D7:** con `auto`, una crisis va a Bienestar (D3 de este ADR).
- **D8:** sigue como está. La opción (D7 de este ADR) apaga el clasificador; la
  detección de crisis por patrones no depende de ella. Hasta cerrar las compuertas de
  ADR-028, el clasificador solo ve datos sintéticos.

## Consecuencias positivas

- Con la opción prendida, la persona escribe sin elegir modo, y puede corregirlo.
- El código y el contrato llegan antes que la medición: prenderlo es solo config.
- Elegir a mano y los clientes que no mandan `auto` no cambian.
- Sin migraciones: la marca de sensible y el resumen siguen dependiendo del modo de la
  sesión.
- Una crisis queda en Bienestar sin depender del modelo.

## Consecuencias negativas

- Una llamada más por mensaje `auto` y hasta 3 s más de espera antes de la respuesta.
- Un cambio de modo corta el hilo: el modelo no ve los turnos del modo anterior.
- Un modo mal elegido responde igual; si es Productividad, puede ejecutar una tool que la
  persona no pidió.
- Un modelo que razona aunque se le pida que no puede gastar los 16 tokens pensando: cae
  al respaldo. Hay que medirlo con el proveedor real.
- Hasta correr la suite de enrutamiento contra los proveedores, la calidad del
  clasificador no está medida, y la opción sigue apagada.
- Con la opción apagada, `auto` no cambia de modo salvo por una crisis: el cliente
  no lo ofrece.
