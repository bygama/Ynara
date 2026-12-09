# ADR-036: Streaming real del chat, con un evento por tool y el commit único del turno

## Estado

Aceptado (2026-12-08, dueño del producto) — enmendado por
[ADR-040](./ADR-040-texto-previo-a-una-tool.md) (D3): el texto que el modelo escribe antes
de una tool se retira con `discard` y no se guarda.

Enmienda [ADR-024](./ADR-024-streaming-atomicity-over-ttfb.md): `/v1/chat/stream` deja de
ser un stream cosmético. El camino de ADR-024 queda como el interruptor de operación
(`CHAT_STREAM_LIVE=false`) y como el del turno de crisis. Enmienda
[ADR-031](./ADR-031-cliente-nativo-messages-api.md) D7 solo en el stream: el texto parcial
de una respuesta rechazada ya se mostró, pero se sigue descartando de lo que se guarda.

El dueño del producto eligió este diseño en lugar del propuesto en el PR #536. Las
diferencias están en D7. (El número 035 lo usa el PR #602.)

## Fecha

2026-12-08

## Contexto

ADR-024 fijó que `/v1/chat/stream` corre el turno entero, lo commitea y recién después
re-emite el texto en ventanas de 6 caracteres. Para la persona todo el turno es espera,
y en los modos con tools («agendame el dentista») la web solo puede decir «Pensando»
hasta que llega el texto de golpe. El issue #598 pide streaming real y un evento por
tool que corre.

ADR-024 descartó el streaming real por tres riesgos, y su trigger de re-evaluación pedía
no perder la atomicidad, sino recuperarla bajo streaming:

1. un fallo a mitad del stream deja respuesta parcial y transacción a medias;
2. los errores de validación, sesión y tope salen como eventos y no como status HTTP;
3. el generator podría tocar atributos del ORM con la sesión ya cerrada.

El PR #536 propuso streaming real solo para el alias `conversacional`, guardando el turno
al cerrar en una transacción propia, sin guardar nada ante un corte, con una marca de
opt-in del cliente y una opción apagada hasta medir. Su review dejó cuatro bloqueantes
abiertos. El principal: con dos caminos según el modo, el cliente no puede saber qué
significa un stream cortado.

Lo que ya había en el código:

- Los clientes de los proveedores parsean SSE (`_stream.py`, `_anthropic_stream.py`).
- `ResilientClient.stream` pasa al respaldo antes del primer chunk.
- `MeteredClient` anota el uso de un stream.
- El turno tiene un solo commit al final (`ChatService.run_turn`). Las escrituras de
  tools van en un savepoint que se descarta si el turno degrada (ADR-022).

## Decisión

### D1 — Todos los modos, todas las vueltas del tool loop

Con streaming real, cada llamada al modelo del tool loop va por `stream`, en todos los
modos. No se sabe de antemano qué vuelta responde con texto: la primera puede llamar una
tool o contestar. Cada chunk de texto sale como `token` y cada chunk de razonamiento
como `reasoning`, a medida que llegan.

`stream_completion` arma con los chunks el mismo `CompletionResult` que daría `complete`:
el texto, el razonamiento, las tool calls, el uso y los bloques crudos del proveedor.
Para eso el stream de Anthropic termina con un chunk que trae los bloques. Después de
cada llamada, el tool loop sigue igual que sin streaming.

`/v1/chat` (JSON) no cambia: sigue con `complete`.

### D2 — Un evento `step` por tool

Cada tool del registry emite `step` `{ tool, status }` al arrancar (`running`) y al
terminar (`done`, o `error` si devolvió `{ error: … }`). Lleva solo el nombre de la tool,
un identificador fijo como `calendar.create_event`, y nunca sus argumentos ni su
resultado, que pueden traer contenido del usuario (regla 4a). Un nombre que el modelo
inventó no es del registry y no emite `step`.

Es display-only. Los parsers que no lo conocen descartan los eventos sin nombre
conocido, y el parser compartido (`sse.ts`) descarta un `step` malformado sin cortar el
turno. No hace falta una marca de opt-in.

### D3 — Lo que se ve es lo que se guarda

El texto que el modelo escribe antes de llamar una tool («Dale, lo agendo») ya se
mostró, así que queda en el texto del turno. Los tramos de cada vuelta se separan con
una línea en blanco, y el acuse o el fallback del final salen como un tramo más.
`''.join` de los `token` es el texto que se guarda como turno del modelo.

La excepción es un rechazo del proveedor (`content_filter`). El parcial ya se mostró y no
se puede retirar, pero se descarta de lo que se guarda, como pide ADR-031 D7. El texto
guardado es el acuse o el fallback.

### D4 — El orden: status HTTP, commit, `done`

- El turno corre en una tarea propia y sus eventos pasan por una cola. El endpoint
  espera el **primer evento** antes de responder. Lo que falla antes sigue saliendo como
  status HTTP sin bytes SSE: el rate limit y el tope diario (429), la sesión (404 y
  409), la validación (422), la autenticación (401) y un `ModelNotServedError` (500).
  Resuelve el riesgo 2 de ADR-024.
- El turno sigue teniendo **un solo commit, al final**, con todo o nada: sesión, turnos,
  escrituras de tools y uso. El `done` sale después del commit, así que significa «el
  turno cerró y quedó como dice `finish_reason`».
- Si algo falla después del primer evento (el commit, un bug), el stream cierra con
  `error` neutro, sin `done`, y la transacción se revierte: no se guarda nada. La
  respuesta queda parcial, pero la transacción no queda a medias. Resuelve el riesgo 1.
- El body solo serializa strings que la tarea ya armó. Nunca toca el ORM. Resuelve el
  riesgo 3.
- Un error del proveedor a mitad del stream degrada el turno como hoy: el fallback sale
  como un tramo más de `token`, el `done` trae `finish_reason="degraded"` y el savepoint
  descarta las escrituras de tools. El cliente ya trata `degraded` descartando el texto.
- El turno de crisis no llama al modelo ni emite nada en vivo: se re-emite entero, como
  en ADR-024.

### D5 — Si el cliente corta, el turno termina y se guarda

Si la persona cierra la pestaña o cancela a mitad del stream, el turno no se cancela.
La tarea sigue hasta el commit, y se guardan los dos turnos y lo que hicieron las tools,
igual que con el stream cosmético. La respuesta HTTP espera la tarea, con la cancelación
blindada, antes de devolverle el control a FastAPI. Así la sesión de la base no se cierra
con el turno en curso. Los tests cubren las dos formas en que corta Starlette (ASGI 2.4
y anteriores).

El proveedor termina su respuesta y se cobra. Cancelar la generación, para ahorrar
tokens o para no guardar el turno, queda para cuando haga falta: hoy no hay un botón que
lo pida y la web ya conserva el parcial al cancelar.

### D6 — Interruptor de operación

`CHAT_STREAM_LIVE` (default `true`). Con `false`, el turno corre entero con `complete` y
se re-emite troceado, sin `step`: exactamente el stream de ADR-024. Sirve para volver
atrás sin deploy de código si un proveedor se comporta mal en streaming.

### D7 — Diferencias con el diseño propuesto en el PR #536

| Punto | PR #536 | Este ADR | Por qué |
|---|---|---|---|
| Alcance | Solo el alias `conversacional` | Todos los modos, con `step` por tool | El pedido de #598 es justamente decir «Agendando…» en los modos con tools. Con un solo camino, un stream cortado significa lo mismo en cualquier modo: era el bloqueante 1 de la review de #536. |
| Qué se guarda si el cliente corta | Nada: el turno se guarda al cerrar, en otra transacción | El turno termina y se guarda entero | Si el modelo ya agendó, el evento existe aunque la persona se vaya: guardar el turno deja el historial de acuerdo con la base. Partir el turno en dos transacciones traía de vuelta las preguntas del bloqueante 2 de esa review (la sesión nueva, la validación partida). |
| Marca de opt-in del cliente | Solo para pedidos que la declaran | Sin marca | `token`, `reasoning` y `done` mantienen nombres y payloads, y `step` lo ignoran los parsers viejos. El `done` sale siempre después del commit, en los dos caminos. |
| Interruptor | Apagado hasta medir el tiempo al primer pedazo | `CHAT_STREAM_LIVE`, prendido | El costo de equivocarse es bajo y volver atrás es cambiar una variable. La medición sigue valiendo para afinar, no para habilitar. |
| Conexión a la base durante la generación | Ninguna | La transacción del turno sigue abierta mientras el modelo escribe | Es lo que ya pasa en `/v1/chat`, con 1-2 workers (ADR-020). Mantiene el commit único sin partirlo. |

## Consecuencias

### Positivas

- La espera baja al tiempo hasta el primer token, en todos los modos.
- La web puede decir qué está haciendo Ynara mientras corre una tool.
- La atomicidad del turno no cambia: un solo commit, y el `done` como señal de cierre.
- Volver al stream cosmético es cambiar una variable.

### Negativas

- **Sin respaldo después del primer chunk.** Antes del primer chunk,
  `ResilientClient.stream` reintenta y pasa al respaldo como `complete` (backoff, el
  `Retry-After` corto de un 429), y con todos los breakers abiertos levanta sin llamar a
  nadie, así el turno degrada enseguida. Después del primer chunk, un corte degrada el
  turno: lo que ya se mostró no se puede retirar.
- **Uso desconocido con proveedores sin `stream_usage`.** Una entrada compatible con
  OpenAI sin `stream_usage` no informa el uso del stream, y cada llamada se cobra al tope
  diario como uso desconocido (el contexto más grande de los alias). Antes de producción,
  las entradas de `LLM_PROVIDERS` tienen que tenerlo; Anthropic informa el uso siempre.
- **Un error tardío ya no es un 500.** Si el commit falla, la persona ya vio texto y
  recibe `error`. El turno no queda guardado y el cliente lo muestra como fallido.
- **El razonamiento ya no va todo antes del texto.** `reasoning`, `token` y `step` se
  intercalan. El parcial y el razonamiento de una vuelta que después degrada ya se
  mostraron.
- **La conexión a la base queda tomada mientras el modelo escribe**, como en `/v1/chat`.

## Alternativas descartadas

- **Solo la última vuelta por stream.** Es lo que pedía #598 al pie de la letra, pero no
  se sabe cuál es la última hasta que termina, y en los modos de charla la primera
  vuelta ya es la que responde.
- **Esconder el texto previo a una tool.** Habría que bufferear cada vuelta hasta saber
  si llama una tool, y el texto de la vuelta que responde tampoco saldría en vivo.
- **Cancelar el turno al cortar el cliente.** Ahorra tokens, pero una tool ya ejecutada
  quedaría sin turno que la confirme, o se perdería algo que la persona pidió.
- **El diseño del PR #536.** Ver D7.

## Implementación

PR de #598 (`feat/backend-streaming-real`): `app/llm/turn_events.py`,
`app/llm/tool_loop.py`, `app/llm/router.py`, `app/api/v1/_chat_stream.py`,
`app/api/v1/chat.py`, el chunk final de `providers/anthropic.py`, `StreamStepSchema` en
`packages/shared-schemas` y el contrato en `apps/backend/docs/ENDPOINTS.md`. La UI de los
`step` en la cabecera del turno va en otro PR.

## Links

- [ADR-024](./ADR-024-streaming-atomicity-over-ttfb.md): el stream cosmético que esto
  enmienda.
- [ADR-031](./ADR-031-cliente-nativo-messages-api.md) D5 (bloques crudos en la vuelta) y
  D7 (rechazos).
- [ADR-022](./ADR-022-tools-sincronos-en-chat.md): tools síncronas en el turno y el
  savepoint del turno degradado.
- [ADR-020](./ADR-020-circuit-breaker-cota-workers.md): cota de 1-2 workers.
