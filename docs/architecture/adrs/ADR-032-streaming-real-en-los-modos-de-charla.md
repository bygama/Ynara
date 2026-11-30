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
  devuelven `CompletionChunk` a medida que llegan, y `ResilientClient.stream` pasa al
  respaldo solo antes del primer pedazo. Hoy los usa solo el playground del panel de
  administración.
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
  el texto parcial se descarta y se reemplaza por uno fijo.
- **Texto vacío.** Si el modelo no devuelve texto, se usa ese mismo texto fijo.
- **Turno degradado.** Si falla el proveedor o los embeddings, responde un texto
  fijo con `finish_reason: "degraded"`.

No hay filtros de salida ni controles sobre el texto del modelo. El protocolo de
crisis vive solo en el prompt de Bienestar.

No hay medición. El disparador de ADR-024 pide un TTFB medido en producción y no lo
hay: este ADR se apoya en el cambio de contexto, no en un número. Por eso queda
detrás de una opción apagada (D8).

## Decisión

### D1 — Alcance: los turnos que responde un modo de charla

El streaming real vale para un turno cuando lo responde un modo del alias
`conversacional`. Se decide por turno, con el modo que responde: si ADR-030 cambia un
turno a Productividad o a Memoria, ese turno sigue el camino de ADR-024.

- Productividad y Memoria se quedan con ADR-024: el tool loop usa `complete`, las
  tools escriben dentro del turno ([ADR-022](./ADR-022-tools-sincronos-en-chat.md)) y
  la confirmación depende de lo que hicieron.
- `/v1/chat` (sin stream) no cambia.
- Un turno que se degrada antes de llamar al modelo (por ejemplo, porque fallan los
  embeddings) sale como hoy.

### D2 — Qué pasa antes de abrir el stream

Todo lo que puede fallar sin el modelo corre antes de responder y mantiene sus
códigos HTTP: auth, rate limit, validación, la sesión de chat, el historial, el
contexto de memoria y, cuando exista, la clasificación de ADR-030. Un 401, 404, 409,
422 o 429 sigue llegando como status code.

El stream se abre antes de llamar al modelo, no al recibir su primer pedazo. El primer
evento es el del modo que responde (ADR-030 D4), así la interfaz cambia de color
mientras el proveedor todavía no contestó, y el respaldo de `ResilientClient` puede
tardar sin que el cliente quede sin señal.

Si el modelo falla antes del primer pedazo, el turno se degrada como hoy: texto fijo,
`finish_reason: "degraded"` y nada guardado. El cliente no ve diferencia con el
camino de ADR-024. La excepción es un modelo que no está en la configuración
(`ModelNotServedError`): hoy da 500 y pasa a ser un evento `error`.

### D3 — El turno se guarda al cerrar, entero o nada

- Los turnos USER y MODEL se guardan juntos, en una transacción propia, cuando el
  modelo terminó. El texto guardado es la concatenación de los `token` que vio el
  cliente.
- **`done` es la única señal de que el turno quedó guardado.** Se emite después del
  commit.
- Si el stream se corta (falla el proveedor después del primer pedazo, falla el
  commit o la persona cancela), no se guarda nada: ni el USER ni el MODEL. Es la
  regla de ADR-030 D1: un turno que falló no se guarda y no cambia el modo vigente.
  El cliente recibe `error` en vez de `done`, o el corte de la conexión.
- Durante la generación no queda abierta ninguna conexión ni transacción de la base.
  Una generación larga no ocupa el pool.
- Una sesión de chat nueva queda como queda hoy un turno que falla en una sesión
  nueva: el PR de implementación lo fija con un test.

Este ADR fija estas garantías, no el mecanismo. Cómo se maneja la sesión de la base
dentro del generator se define en el PR, con tests.

### D4 — Lo que hoy se reescribe después de generar

- **Corte por contenido.** El texto parcial ya llegó al cliente. El backend manda un
  evento que le indica descartar lo recibido y después el texto fijo de siempre, que
  es lo que se guarda. El nombre y la forma del evento se fijan en el PR que lo
  agrega, en `apps/backend/docs/ENDPOINTS.md` y en `packages/shared-schemas`.
- **Texto vacío.** Si el modelo termina sin texto, todavía no se mostró nada: se
  manda el texto fijo como `token`.
- **Controles sobre la salida.** Si alguna vez un control de crisis o de seguridad
  tiene que leer el texto del modelo antes de mostrarlo, los turnos que alcanza
  vuelven al camino de ADR-024. Importa sobre todo en Bienestar. La compuerta 2 de
  ADR-028 y D7 de ADR-030 piden el protocolo de crisis en código: si se resuelve sobre
  el mensaje de la persona, antes de generar, convive con este ADR.

### D5 — Solo para clientes que lo piden

Web y móvil consumen `/v1/chat/stream` con el mismo parser. Hoy los dos tratan el fin
del stream sin `done` como un mensaje terminado, e ignoran los eventos que no conocen.
Con streaming real, un corte se vería como una respuesta guardada, y el evento de
descartar de D4 se perdería.

Por eso el pedido dice de forma explícita que el cliente entiende el stream real,
igual que ADR-030 D1 marca los pedidos de clientes anteriores. Un pedido sin esa marca
sigue el camino de ADR-024. Un cliente que la manda se compromete a:

- tratar el fin del stream sin `done` como un turno que no se guardó, y mostrarlo así;
- aplicar el evento de descartar de D4;
- conservar el mensaje de la persona para reenviarlo.

### D6 — Cancelar corta la generación

Si la persona cancela, el cliente cierra la conexión. El backend deja de leer al
proveedor, cierra su request y no guarda nada (D3). `ResilientClient` ya trata ese
corte como una cancelación y no como un fallo del proveedor: no cuenta para el
circuit breaker. El proveedor puede cobrar lo que alcanzó a generar.

### D7 — Uso de tokens y tiempos

- **Uso de tokens.** El stream tiene que informar el uso de tokens al cerrar, como
  `complete` (ADR-031 D8). Hoy `CompletionChunk` no lo trae y el playground no cuenta
  los tokens de entrada. Sin eso, la compuerta 3 de ADR-028 (costo por tipo de
  llamada) queda ciega justo en los modos de charla.
- **Timeout.** El de hoy es por request completo. En el stream se separa en uno entre
  pedazos y uno total por turno, y `check_resilience_budget` valida el peor caso con
  los dos.

### D8 — Detrás de una opción, apagada

El streaming real entra detrás de una opción de configuración apagada por defecto.
Apagada, todos los turnos siguen ADR-024.

Antes de prenderla:

- se mide contra cada proveedor de la lista el tiempo hasta el primer pedazo y el
  total, con y sin streaming real, dentro de la compuerta 5 de ADR-028;
- prenderla es una decisión de quien responde por el producto y queda registrada en
  el PR que cambia la opción.

## Consecuencias positivas

- En los modos de charla la persona ve la respuesta a medida que se escribe: la
  espera hasta el primer pedazo deja de ser la del turno entero.
- Cancelar corta la generación de verdad y deja de gastar tokens.
- El cambio de modo de ADR-030 se ve apenas se abre el stream.
- Se usa el streaming que los dos clientes de proveedor ya implementan y prueban.
- Productividad y Memoria no cambian: sus garantías de ADR-022 y ADR-024 siguen
  iguales.

## Consecuencias negativas

- **Reabre una decisión.** El orden transaccional que `chat.py` marca como «NO
  re-litigar» deja de valer en los modos de charla. ADR-024 la había cerrado.
- **Dos caminos para el chat.** `/v1/chat` y `/v1/chat/stream` dejan de compartir
  `run_turn` en esos modos: pueden divergir. Hay que compartir lo de antes de generar
  y la persistencia, y probar que los dos caminos guardan lo mismo.
- **`done` se puede perder.** Si el commit sale bien y la conexión se corta antes de
  `done`, el turno queda guardado y el cliente lo muestra como fallido. Si la persona
  reenvía, el mensaje queda dos veces en el historial. Reconciliar pide un endpoint
  de turnos de una sesión, que hoy no existe.
- **Cancelar no guarda.** La persona leyó una respuesta parcial que no queda en el
  historial, y el modelo no la ve en el turno siguiente.
- **Contrato más complejo.** Un evento nuevo, la marca del pedido y otra semántica
  para el fin del stream, en backend, web, móvil y `shared-schemas`.
- **Corte por contenido visible.** La persona puede leer parte de un texto que
  después se retira.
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
  historial respuestas que el modelo no terminó, y contradice ADR-030 D1.
- **Guardar el turno USER al empezar** (el plan que anotaba ADR-024). Un turno que
  falla dejaría un mensaje sin respuesta en el historial y movería el modo vigente
  sin que nadie respondiera.
- **Esperar el primer pedazo antes de abrir el stream.** Conserva el 500 de
  `ModelNotServedError`, pero atrasa el evento del modo y deja al cliente sin señal
  mientras corren los reintentos y el respaldo.
- **Activarlo para todos los clientes sin marca.** Web y móvil de hoy tomarían un
  corte por una respuesta guardada y no verían el evento de descartar.

## Relación con otros ADRs

- **Reemplaza** a [ADR-024](./ADR-024-streaming-atomicity-over-ttfb.md) para los
  turnos que responde un modo de charla, con la opción de D8 prendida. Para el resto,
  ADR-024 sigue vigente. Al aceptar este ADR se anota en el Estado de ADR-024 y en el
  índice de ADRs.
- **Se apoya en** [ADR-030](./ADR-030-el-modo-se-decide-por-mensaje.md): el modo que
  responde se conoce antes de generar (D4) y un turno que falla no se guarda (D1).
- **Se apoya en** [ADR-031](./ADR-031-cliente-nativo-messages-api.md) D9 y en el
  cliente compatible con OpenAI: el streaming del proveedor ya está implementado.
- **Usa las compuertas de** [ADR-028](./ADR-028-inferencia-por-api.md): costo (3) y
  latencia (5). Hasta cerrarlas, solo datos sintéticos.
- **No cambia** [ADR-022](./ADR-022-tools-sincronos-en-chat.md): los modos con tools
  siguen igual.

Al implementarlo se actualizan los textos que describen el stream como cosmético:
`/v1/chat/stream` en `apps/backend/docs/ENDPOINTS.md`, la nota de latencia de
ADR-028, el pendiente de streaming real en `docs/planning/PENDIENTES-2026-11.md` y el
docstring de `apps/backend/app/api/v1/chat.py`.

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
