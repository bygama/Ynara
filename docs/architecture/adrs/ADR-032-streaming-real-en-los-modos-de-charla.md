# ADR-032: Streaming real en los modos de charla

## Estado

Propuesto

## Fecha

2026-11-30

## Contexto

`POST /v1/chat/stream` hoy corre el turno entero, lo guarda y recién después abre el
stream: trocea el texto final en pedazos de 6 caracteres y los manda como eventos
`token` ([ADR-024](./ADR-024-streaming-atomicity-over-ttfb.md)). El primer pedazo
llega cuando el modelo ya terminó de escribir. ADR-024 eligió eso a propósito: un turno
que falla no deja nada guardado a medias y el cliente recibe un 500 sin un solo byte
de stream.

Desde entonces cambiaron tres cosas:

- **La inferencia es por API** ([ADR-028](./ADR-028-inferencia-por-api.md)). A la
  generación se suman el viaje hasta el proveedor y su cola, y el respaldo puede
  sumar reintentos. ADR-028 ya anota que, con el stream cosmético, lo que pesa es la
  latencia total del turno.
- **Los dos clientes de proveedor ya transmiten.** `OpenAICompatClient.stream` y
  `AnthropicClient.stream` ([ADR-031](./ADR-031-cliente-nativo-messages-api.md) D9)
  devuelven `CompletionChunk` a medida que llegan. Hoy los usa solo el playground del
  panel de administración. `ResilientClient.stream` pasa al respaldo antes del primer
  pedazo, pero no tiene la resiliencia de `complete`: no reintenta el mismo
  proveedor, no espera un `Retry-After`, no tiene presupuesto total y no degrada.
- **El modo es del mensaje** ([ADR-030](./ADR-030-el-modo-se-decide-por-mensaje.md)).
  Se conoce antes de generar, y D4 pide que el stream lo informe antes del primer
  evento de contenido.

Los modos de charla (Estudio, Bienestar y Vida, alias `conversacional`) son los que
más ganan y los que menos arriesgan:

- **Respuestas largas.** Una explicación de Estudio o una charla de Vida es más larga
  que la confirmación de una acción, así que la espera hasta el primer pedazo es
  mayor.
- **Sin tools.** El alias no llama tools (`tools_enabled: []` en los tres), así que
  no hay vueltas del agente ni acciones que confirmar.
- **Sin escritura en memoria por turno.** `writes_memory` es falso: al guardar el
  turno no se encola consolidación.

Lo que el turno le hace hoy al texto después de generarlo es poco:

- **Corte por contenido.** Si el proveedor corta por contenido (`content_filter`),
  el texto parcial y el razonamiento se descartan y se reemplazan por un texto fijo
  (ADR-031 D7).
- **Texto vacío.** Si el modelo no devuelve texto, se usa ese mismo texto fijo.
- **Turno degradado.** Si fallan el proveedor o los embeddings, responde un texto
  fijo con `finish_reason: "degraded"`. No se guardan turnos, pero una sesión de chat
  nueva sí queda guardada.

No hay filtros de salida ni controles sobre el texto del modelo. El protocolo de
crisis vive solo en el prompt de Bienestar.

No hay medición. El disparador de ADR-024 pide un TTFB medido en producción y no lo
hay: este ADR se apoya en el cambio de contexto, no en un número. Por eso queda
detrás de una opción apagada (D8).

## Decisión

### D1 — Alcance: los turnos que responde un modo de charla

El streaming real vale para un turno cuando lo responde un modo del alias
`conversacional`, el cliente lo pidió (D5) y la opción de D8 está prendida. Se decide
por turno, con el modo que responde. Al resto de los turnos los llamamos **turnos en
diferido**: siguen el camino de ADR-024. Eso incluye los que ADR-030 cambie a
Productividad o a Memoria.

- Productividad y Memoria se quedan con ADR-024: el tool loop usa `complete`, las
  tools escriben dentro del turno ([ADR-022](./ADR-022-tools-sincronos-en-chat.md)) y
  la confirmación depende de lo que hicieron.
- `/v1/chat` (sin stream) no cambia.
- Un turno que se degrada antes de llamar al modelo (por ejemplo, porque fallan los
  embeddings) es un turno en diferido.

### D2 — Qué pasa antes de abrir el stream

Antes de responder corre todo lo que no necesita la respuesta del modelo:

- auth, rate limit y validación;
- la sesión de chat y el historial;
- el contexto de memoria;
- el chequeo de que el modelo del alias está en la configuración (`serves_model`);
- cuando exista, la clasificación de ADR-030.

Esos pasos conservan sus códigos HTTP: un 401, 404, 422, 429 o el 500 de un modelo que
no está en la configuración siguen llegando como status code. La clasificación sí es
una llamada al modelo: su latencia se suma al tiempo hasta el primer evento y se mide
en D8.

El stream se abre antes de llamar al modelo para responder, no al recibir su primer
pedazo. El primer evento dice el modo que responde (ADR-030 D4) y si el turno es en
vivo o en diferido (D5). Así la interfaz cambia de color mientras el proveedor todavía
no contestó.

**Hasta el primer pedazo, el stream tiene la misma resiliencia que `complete`:**
reintentos con backoff, respeto del `Retry-After`, el presupuesto total del turno,
respaldo y circuit breakers. Si se agota todo eso, el turno se degrada como hoy: texto
fijo, `finish_reason: "degraded"` y ningún turno guardado. Para el cliente no hay
diferencia con un turno en diferido degradado. Un pedazo que solo trae razonamiento
cuenta como primer pedazo: desde ahí no hay respaldo.

### D3 — El turno se guarda al cerrar, entero o nada

- **Sesión nueva.** Si la conversación es nueva, su sesión de chat se guarda antes de
  llamar al modelo. Si el turno después no se guarda, la sesión queda sin turnos, como
  queda hoy con un turno degradado. Los eventos `error` llevan el `session_id`.
- **Sin transacción abierta.** Durante la generación no queda abierta ninguna conexión
  ni transacción de la base. Una generación larga no ocupa el pool.
- **Al cerrar.** Los turnos USER y MODEL se guardan juntos, en una transacción propia,
  cuando el modelo terminó. El texto guardado es el que queda en pantalla después de
  aplicar el evento de descartar de D4.
- **`done` dice si el turno quedó guardado.** Sale después del commit y lo informa en
  un campo explícito, en cualquier turno de un cliente que pidió el stream real.
  - Es falso en un turno degradado.
  - También es falso cuando la persistencia agota los reintentos, que hoy manda
    `done` igual.
- **Corte en un turno en vivo.** No se guarda nada, ni el USER ni el MODEL. Pasa si
  falla el proveedor después del primer pedazo, si falla el commit o si la persona
  cancela. El cliente recibe `error` en vez de `done`, o el corte de la conexión.
  ADR-030 D1 ya dice que un turno que falló no se guarda y no cambia el modo vigente.
  Este ADR trata igual una cancelación.

Este ADR fija estas garantías, no el mecanismo. Cómo se maneja la sesión de la base
alrededor del generator se define en el PR, con tests (D8).

### D4 — Lo que hoy se reescribe después de generar

- **Corte por contenido.** El texto parcial, y el razonamiento si lo hubo, ya
  llegaron al cliente. El backend manda un evento que le indica descartar lo recibido
  y después el texto fijo de siempre, que es lo que se guarda. El nombre y la forma
  del evento se fijan en el PR que lo agrega, en `apps/backend/docs/ENDPOINTS.md` y en
  `packages/shared-schemas`. Esto enmienda ADR-031 D7 para los turnos en vivo: el
  texto rechazado se retira, pero ya se mostró.
- **Texto vacío.** Si el modelo termina sin texto, todavía no se mostró nada: se
  manda el texto fijo como `token`.
- **Razonamiento.** Se transmite en vivo con los eventos `reasoning` de hoy, separado
  del texto. El alias `conversacional` pide no razonar, pero un proveedor puede
  mandar razonamiento igual.
- **Controles sobre la salida.** Si un control de crisis o de seguridad tiene que leer
  el texto del modelo antes de mostrarlo, los turnos que alcanza pasan a ser en
  diferido. Importa sobre todo en Bienestar. La compuerta 2 de ADR-028 y ADR-030 D7
  piden el protocolo de crisis en código. Si se resuelve sobre el mensaje de la
  persona, antes de generar, convive con este ADR. Qué ve la persona ante un rechazo
  en Bienestar sigue pendiente de esa compuerta, como dejó ADR-031 D7.

### D5 — Solo para clientes que lo piden

Web y móvil consumen `/v1/chat/stream` con el mismo parser. Hoy los dos tratan el fin
del stream sin `done` como un mensaje terminado, e ignoran los eventos que no conocen.
Con streaming real, un corte se vería como una respuesta guardada, y el evento de
descartar de D4 se perdería.

Por eso el pedido dice de forma explícita que el cliente entiende el stream real, igual
que ADR-030 D1 marca los pedidos de clientes anteriores. Un pedido sin esa marca
recibe todos sus turnos en diferido, con el contrato de hoy.

Un cliente que manda la marca se compromete a:

- leer en el primer evento si el turno es en vivo o en diferido;
- en un turno en vivo, tratar el fin del stream sin `done` como un turno que no se
  guardó, mostrarlo así y volver al modo vigente si el primer evento había mostrado
  otro;
- en un turno en diferido, tratar ese fin como hoy, porque el turno ya estaba guardado
  antes de abrir el stream;
- mirar en `done` si el turno quedó guardado;
- aplicar el evento de descartar de D4;
- conservar el mensaje de la persona para reenviarlo.

### D6 — Cancelar corta la generación

Si la persona cancela, el cliente cierra la conexión. El backend deja de leer al
proveedor, cierra su request y no guarda nada (D3).

- El corte se detecta también mientras se espera al proveedor, no recién al escribir
  el próximo evento.
- `ResilientClient` ya trata ese corte como una cancelación y no como un fallo del
  proveedor: no cuenta para el circuit breaker.
- El proveedor puede cobrar lo que alcanzó a generar.

### D7 — Uso de tokens y tiempos

- **Uso de tokens.** El stream tiene que informar el uso de tokens al cerrar, con las
  mismas partes que `complete` (ADR-031 D8), y el turno tiene que registrarlo.
  - Hoy `CompletionChunk` no lo trae.
  - Hoy el turno tampoco registra el uso de `complete` en ningún modo: la compuerta 3
    de ADR-028 no tiene datos del chat.
  - Un stream cortado no recibe el uso del cierre. Se registra como cortado, y la
    compuerta 3 decide cómo estimar su costo.
- **Tiempos.** El timeout de cada proveedor ya actúa sobre cada lectura, así que en
  el stream funciona como un tope entre pedazos. Falta el tope total del turno, que en
  `complete` pone `ResilientClient`. `check_resilience_budget` valida el peor caso con
  los dos.

### D8 — Detrás de una opción, apagada

El streaming real entra detrás de una opción de configuración apagada por defecto.
Apagada, todos los turnos son en diferido.

Antes de prenderla:

- **Medición.** Se mide contra cada proveedor de la lista, dentro de la compuerta 5
  de ADR-028:
  - el tiempo hasta el primer pedazo y el total, con y sin streaming real;
  - la latencia del clasificador de ADR-030, si está prendido.
- **Respaldo.** Se prueba el respaldo de este camino, que es la compuerta 4 de
  ADR-028.
- **Bienestar.** Antes de prenderla para Bienestar, la compuerta 2 tiene que haber
  decidido si el protocolo de crisis lee la salida del modelo (D4).
- **Decisión.** Prenderla es una decisión de quien responde por el producto, y queda
  registrada en el PR que cambia la opción.

El PR de implementación prueba, además de lo de D3:

- que durante la generación no queda ocupada ninguna conexión del pool;
- que `/v1/chat` y `/v1/chat/stream` guardan lo mismo para el mismo turno, el
  degradado incluido;
- que una cancelación cierra el request al proveedor en el momento.

## Consecuencias positivas

- En los modos de charla la persona ve la respuesta a medida que se escribe: la
  espera hasta el primer pedazo deja de ser la del turno entero.
- Cancelar corta la generación de verdad y deja de gastar tokens.
- El cambio de modo de ADR-030 se ve apenas se abre el stream.
- Se usa el streaming que los dos clientes de proveedor ya implementan y prueban.
- El turno empieza a registrar su uso de tokens, que la compuerta 3 necesita en
  todos los modos.
- Productividad y Memoria no cambian: sus garantías de ADR-022 y ADR-024 siguen
  iguales.

## Consecuencias negativas

- **Reabre una decisión.** El orden transaccional que `chat.py` marca como «NO
  re-litigar» deja de valer en los turnos en vivo. ADR-024 la había cerrado.
- **Dos caminos para el chat.** `/v1/chat` y `/v1/chat/stream` dejan de compartir
  `run_turn` en esos turnos, y pueden divergir. Hay que compartir lo de antes de
  generar y la persistencia, y el test de paridad de D8 lo vigila.
- **`ResilientClient.stream` necesita trabajo.** Hay que darle la resiliencia de
  `complete` hasta el primer pedazo. Después del primero no hay respaldo: un fallo a
  mitad de respuesta corta el turno.
- **`done` se puede perder.** Si el commit sale bien y la conexión se corta antes de
  `done`, el turno queda guardado y el cliente lo muestra como no guardado. Si la
  persona reenvía, el mensaje queda dos veces en el historial. Una clave de
  idempotencia por turno, generada por el cliente, lo evitaría sin un endpoint de
  turnos; se decide en el PR de implementación.
- **Sesiones sin turnos.** Una conversación nueva cuyo primer turno se corta deja una
  sesión vacía, como hoy un turno degradado.
- **Cancelar no guarda.** La persona leyó una respuesta parcial que no queda en el
  historial, y el modelo no la ve en el turno siguiente.
- **Contrato más complejo.** Un evento nuevo, la marca del pedido, el tipo de turno
  en el primer evento, el campo de guardado en `done` y otra semántica para el fin del
  stream. Toca backend, web, móvil y `shared-schemas`.
- **Corte por contenido visible.** La persona puede leer parte de un texto que
  después se retira, también en Bienestar.
- **Nada guardado a medias, pero sí mostrado a medias.** El estado intermedio que
  ADR-024 evitaba existe del lado del cliente: tokens en pantalla y turno sin guardar.
- **Sin medición previa.** La decisión no se apoya en un TTFB medido. D8 lo compensa
  dejando la opción apagada hasta medir.

## Alternativas descartadas

- **Seguir con ADR-024 en todos los modos.** Mantiene la atomicidad simple, pero con
  inferencia por API y respuestas largas la persona espera el turno entero antes de
  leer una palabra, y no puede cancelar.
- **Streaming real también en Productividad y Memoria.** El tool loop decide entre
  llamar tools y responder, y la confirmación depende de lo que escribieron las
  tools. Transmitir ahí obliga a resolver acciones a medio mostrar.
- **Guardar el texto parcial** cuando el stream se corta o se cancela. Deja en el
  historial respuestas que el modelo no terminó, y no sigue la regla de ADR-030 D1.
- **Guardar el turno USER al empezar** (el plan que anotaba ADR-024). Un turno que
  falla dejaría un mensaje sin respuesta en el historial y movería el modo vigente
  sin que nadie respondiera.
- **Esperar el primer pedazo antes de abrir el stream.** Atrasa el evento del modo y
  deja al cliente sin señal mientras corren los reintentos y el respaldo. El 500 de un
  modelo que no está en la configuración se conserva igual con el chequeo de D2.
- **Activarlo para todos los clientes sin marca.** Web y móvil de hoy tomarían un
  corte por una respuesta guardada y no verían el evento de descartar.

## Relación con otros ADRs

- **Supersede parcialmente** a [ADR-024](./ADR-024-streaming-atomicity-over-ttfb.md):
  solo en los turnos en vivo. Para los turnos en diferido, ADR-024 sigue vigente.
- **Enmienda** [ADR-031](./ADR-031-cliente-nativo-messages-api.md) D7 en los turnos
  en vivo: el texto rechazado se descarta, pero después de mostrarse (D4). Qué ve la
  persona ante un rechazo en Bienestar sigue pendiente de la compuerta 2 de ADR-028.
- **Se apoya en** [ADR-030](./ADR-030-el-modo-se-decide-por-mensaje.md): el modo que
  responde se conoce antes de generar (D4) y un turno que falla no se guarda (D1).
- **Se apoya en** ADR-031 D9 y en el cliente compatible con OpenAI: el streaming del
  proveedor ya está implementado.
- **Usa las compuertas de** [ADR-028](./ADR-028-inferencia-por-api.md): crisis (2),
  costo (3), respaldo (4) y latencia (5). Hasta cerrar las cinco, solo datos
  sintéticos.
- **No cambia** [ADR-022](./ADR-022-tools-sincronos-en-chat.md): los modos con tools
  siguen igual.

Al aceptar este ADR se anota en el Estado de ADR-024 (la parte que reemplaza), de
ADR-031 (la enmienda a D7) y de ADR-028 (su nota de latencia deja de valer para los
turnos en vivo), y en el índice de ADRs. Al implementarlo se actualizan
`/v1/chat/stream` en `apps/backend/docs/ENDPOINTS.md`, el pendiente de streaming real
en `docs/planning/PENDIENTES-2026-11.md` y el docstring de
`apps/backend/app/api/v1/chat.py`.

## Links

- [`apps/backend/app/api/v1/chat.py`](../../../apps/backend/app/api/v1/chat.py):
  `chat_stream` y su generator.
- [`apps/backend/app/services/chat.py`](../../../apps/backend/app/services/chat.py):
  `ChatService.run_turn`.
- [`apps/backend/app/llm/clients/resilient.py`](../../../apps/backend/app/llm/clients/resilient.py):
  `ResilientClient.stream`.
- [`packages/shared-schemas/src/sse.ts`](../../../packages/shared-schemas/src/sse.ts):
  el parser del stream.
- [`apps/web/src/features/chat/useChatStream.ts`](../../../apps/web/src/features/chat/useChatStream.ts)
  y [`apps/mobile/src/features/chat/useChatStream.ts`](../../../apps/mobile/src/features/chat/useChatStream.ts):
  los consumidores.
