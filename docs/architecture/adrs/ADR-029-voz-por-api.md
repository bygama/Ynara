# ADR-029: La voz hablada se consume por API

## Estado

Aceptado

<!-- Aprobado por `MateoGs013` (CODEOWNER) el 2026-11-30 («Sí, voz acá»; proveedores configurables, mínimo OpenAI y ElevenLabs). -->

## Fecha

2026-11-22

## Contexto

Hablarle a Ynara es parte de la experiencia que el producto quiere ofrecer: el
prototipo navegable ([`docs/prototypes/demo/`](../../prototypes/demo/)) ya
muestra la pantalla de voz completa (cinco estados, subtítulos palabra por
palabra, interrupción, manos libres). Pero la demo la resuelve con la **Web
Speech API** del navegador, y ese camino no sirve para el producto:

- **El audio sale hacia el fabricante del navegador.** En Chrome, el
  reconocimiento puede enviar el audio a los servidores de Google, por fuera de
  todo control del backend. Contradice la regla #4a de `AGENTS.md` (los datos
  de usuario solo van a los proveedores de IA aprobados en 4b, y solo para la
  inferencia): el navegador no es un proveedor aprobado ni firmó nada.
- **No garantiza español rioplatense.** Las voces y el reconocimiento
  disponibles dependen del navegador y el sistema operativo de cada persona.
- **No hay infraestructura propia donde correrlo.**
  [ADR-028](./ADR-028-inferencia-por-api.md) eliminó la GPU propia y todo el
  serving local: montar STT/TTS on-prem revertiría esa decisión para un solo
  feature.

Quedaba decidir si la voz entra al producto de la tesis o queda como
demostración. La decisión de producto es que **entra**, con la misma
arquitectura que el resto de la IA.

## Decisión

### D1 — Reconocimiento y síntesis por API

El audio a texto (STT) y el texto a audio (TTS) se consumen por API de
proveedores externos. Igual que en ADR-028: nada de SDKs de proveedor; cliente
HTTP genérico, proveedor definido por configuración.

En la primera versión el audio a texto recibe **la toma entera** (la persona
habla, suelta y se transcribe todo junto) y el texto a audio sale en
**streaming** hacia el cliente, para que la respuesta empiece a sonar antes de
estar completa. El reconocimiento en streaming (subtítulos mientras se habla,
interrupción) queda para una versión posterior, sin cambiar esta decisión.

### D2 — El audio es efímero

El backend **no guarda audio**: el audio entrante se transcribe y se descarta;
el saliente se sintetiza y se descarta. Lo único que persiste es el **texto**
del turno, por el mismo camino que un mensaje escrito (cifrado, memoria,
consolidación). Sin archivos de audio en disco, en la base ni en logs.

### D3 — El único lugar que habla con proveedores sigue siendo `providers/`

La regla #4b de `AGENTS.md` cubre también el audio: solo
`apps/backend/app/llm/clients/providers/` habla HTTP con proveedores de voz.
Prohibido llamar APIs de voz desde los frontends — el cliente graba el
micrófono y manda el audio **al backend**, nunca directo a un tercero.

### D4 — Endpoints de audio en el backend

Dos endpoints (audio → texto y texto → audio), documentados en
`apps/backend/docs/ENDPOINTS.md`. El de audio → texto **solo transcribe**: el
cliente manda después ese texto al chat como cualquier mensaje escrito, así un
turno hablado pasa por los mismos controles (crisis, topes, memoria) que uno
escrito. La pantalla de voz del producto consume esos endpoints; la Web Speech
API no se usa en el producto.

### D5 — Proveedores configurables, con las reglas de datos de ADR-028

El proveedor se elige por configuración, **por separado para cada dirección**
(audio → texto y texto → audio). Hay al menos dos: **OpenAI** y
**ElevenLabs**; sumar otro es sumar un cliente en `providers/`, sin tocar los
endpoints. Elegirlos por separado deja combinar, por ejemplo, el reconocimiento
de uno con las voces del otro, o cambiar uno solo si un proveedor retira un
modelo.

Qué datos pueden ir a esos proveedores lo decide la misma regla que para la
inferencia (regla #4b de `AGENTS.md` y ADR-028, con sus enmiendas): la voz no
tiene una regla propia. El audio es un dato del usuario como un mensaje
escrito.

De las compuertas de ADR-028, a la voz le tocan cuatro, igual que a la
inferencia de texto:

- **Legal (1):** la misma regla de datos para los proveedores de voz.
- **Costo (3):** una cuota diaria por usuario, que se reserva antes de llamar
  al proveedor, en segundos de audio y en caracteres leídos.
- **Respaldo (4):** si la voz falla, el producto sigue andando en texto.
- **Latencia (5):** se mide el tiempo de la transcripción y el del primer
  audio.

La de crisis (2) la cubre el chat, porque el texto transcripto entra por ahí.

Que el backend no guarde audio (D2) no dice nada de lo que hace el proveedor:
cada uno retiene según su política. ElevenLabs, por ejemplo, retiene por
defecto lo que recibe, y el modo sin retención es solo para clientes
enterprise. La política de retención de cada proveedor entra en la evaluación
legal, igual que la de los proveedores del LLM.

## Consecuencias positivas

- La voz entra a la tesis con calidad real de STT/TTS en español, sin montar ni
  operar serving de audio propio.
- Una sola arquitectura de IA externa (ADR-028 + este ADR): mismas compuertas,
  misma configuración por entorno, mismo lugar único (`providers/`).
- La promesa de privacidad queda decible: el backend no guarda el audio y el
  audio no pasa por el fabricante del navegador (lo que retiene el proveedor
  depende de su política, ver D5).

## Consecuencias negativas

- Cada proveedor tiene su propio formato de API: cada uno suma un cliente que
  mantener.
- Los modelos de voz cambian rápido. OpenAI anunció que sus modelos actuales de
  texto a audio se apagan el 2027-01-06; por eso cada dirección se configura por
  separado.
- Latencia de red en el loop hablar→escuchar. Con la toma entera, la
  transcripción empieza recién cuando la persona termina de hablar.
- Costo por minuto de audio que se suma al costo por token del LLM.
- Dependencia de un tercero también para la voz; si el proveedor de voz se cae,
  el producto degrada a solo texto.

## Alternativas descartadas

- **Web Speech API en el producto.** El audio viaja al fabricante del navegador
  (incompatible con la regla #4a) y las voces en español no están garantizadas.
  Queda solo en la demo, presentada como demostración.
- **STT/TTS en servidor propio.** Exigiría recuperar la GPU y la operación que
  ADR-028 acaba de eliminar (pesos, serving, una máquina prendida y expuesta),
  para un solo feature.
- **Dejar la voz fuera de la tesis.** Era la opción barata, pero la voz es
  parte central de la experiencia que la demo propone; se decidió cumplirla,
  no retirarla.

## Relación con otros ADRs

- **Extiende** [ADR-028](./ADR-028-inferencia-por-api.md): la arquitectura de
  proveedores por API cubre también el audio.
