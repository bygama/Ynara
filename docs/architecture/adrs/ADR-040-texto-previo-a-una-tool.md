# ADR-040: El texto que el modelo escribe antes de una tool se retira y no se guarda

## Estado

Aceptado (2026-12-09, dueño del producto, #677). La decisión fue «no se muestra ni se
guarda»; que el texto se vea un momento hasta el `discard` es parte aceptada de esta
forma de hacerlo (ver Consecuencias).

Enmienda [ADR-036](./ADR-036-streaming-real-del-chat.md) D3 (lo que se ve es lo que se
guarda) para el texto previo a una tool. El resto de ADR-036 no cambia, tampoco el parcial
de un rechazo del proveedor.

## Fecha

2026-12-09

## Contexto

En los turnos en que el razonamiento adaptativo del alias `agente` no razona, el modelo
escribe sus notas de trabajo como texto, justo antes de la tool call: «No dijo hora, así
que va a las 09:00.», «Hoy es miércoles 25, así que el sábado es el 28.». Con ADR-036 D3
ese texto sale en vivo y queda en el turno guardado. El prompt de Productividad de #668 lo
bajó de 10 de 30 intentos a entre 1 y 4 de 30, según la corrida de la suite `tool_reply`.
Un prompt baja la frecuencia pero no la garantiza.

Mientras corre una tool, la cabecera del turno ya dice qué hace Ynara («Agendando»,
«Pensando», con los `step` de ADR-036 D2). El texto previo a la tool no le agrega nada a
la persona.

ADR-036 descartó esconderlo porque exigía bufferear cada vuelta hasta saber si llama una
tool. Este ADR lo esconde sin bufferear.

## Decisión

### D1 — La respuesta es el texto de la última vuelta

El texto de una llamada al modelo que pide tools no es parte de la respuesta. El texto del
turno, el que se guarda en `conversation_turns` y el que ve el modelo en el turno
siguiente, es el de la última vuelta, igual que en `/v1/chat`. Si quedó vacío, sale el
acuse de siempre («Listo, hecho.», o la línea neutra si lo cortó un tope).

El modelo sí ve su texto en el historial de la vuelta: la Messages API necesita los
bloques tal como los devolvió (ADR-031 D5).

### D2 — Sale en vivo y se retira con `discard`

No se sabe que viene una tool hasta que el modelo la pide, así que el texto sigue saliendo
token a token. Cuando la llamada cierra con tools que se van a ejecutar, el backend manda
`event: discard`, `data: {}`, antes del primer `step`. El cliente saca de la vista el texto
del turno que ya mostró. El tramo siguiente arranca sin el separador `\n\n`.

- Solo sale si se mostró texto en el turno desde el último `discard`.
- Un turno sin tools no lo recibe y no cambia nada: ni latencia ni eventos.
- Sale también ante una tool que el modelo inventó (que no emite `step`).
- No va al canal de razonamiento. «Ver razonamiento» muestra el `reasoning` del proveedor,
  y mezclar estas notas lo volvería otra cosa.

### D3 — Compatible en cualquier orden de deploy

El parser compartido (`sse.ts`) descarta los eventos que no conoce. Una web o una app
anterior ignora `discard`: sigue mostrando el texto previo hasta recargar la conversación,
que ya viene sin él. Una web nueva contra un backend anterior nunca lo recibe. El deploy va
backend primero.

### D4 — Las evals lo siguen viendo

La suite `tool_reply` lee el texto de cada llamada con tools desde su propio cliente
medidor (`pre_tool_text`) y lo sigue corrigiendo: no se guarda, pero se ve hasta que llega
el `discard`. El prompt de Productividad sigue pidiendo no escribirlo.

## Consecuencias

### Positivas

- Lo que se guarda y lo que ve el modelo en el turno siguiente es la respuesta, sin notas
  internas.
- El streaming token a token de los turnos sin tools no cambia.

### Negativas

- **El texto se ve un momento.** Desde el primer token hasta que el modelo cierra la tool
  call. Con el prompt de #668 pasa en pocos turnos.
- **Un evento más en el contrato del stream.** Web y mobile lo tienen que manejar.

## Alternativas descartadas

- **Bufferear el texto hasta saber si sigue una tool.** El alias `agente` ofrece tools en
  cada llamada, así que el buffer sería en todos los turnos de Productividad y Memoria, y
  el primer token llegaría con la respuesta entera.
- **Bufferear con un tiempo o una heurística** (largo del texto, palabras): adivina y
  sigue mostrando o demorando según el caso.
- **Mandarlo al canal de razonamiento.** Ver D2.
- **Forzar el razonamiento en el `agente`.** Sube el costo y la latencia de todos los
  turnos con tools.

## Implementación

- Backend: `app/llm/tool_loop.py`, `app/llm/turn_events.py` (`discard_text`),
  `StreamDiscardSchema` y el parser en `packages/shared-schemas`, y el contrato en
  `apps/backend/docs/ENDPOINTS.md`.
- Web y mobile: el store saca el texto del turno en vivo al recibir `discard`.

## Links

- [ADR-036](./ADR-036-streaming-real-del-chat.md) D2 (`step`) y D3 (lo que esto enmienda).
- [ADR-031](./ADR-031-cliente-nativo-messages-api.md) D5 (bloques crudos en la vuelta) y
  D7 (rechazos).
- #665 y #668: el prompt que bajó la frecuencia.
