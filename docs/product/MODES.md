# MODES.md — Los 5 modos de Ynara

Ynara tiene 5 modos. Cada uno cambia el alias de modelo, el tono, las
capas de memoria activas y las tools habilitadas. La configuración
canónica vive en [`ynara.config.json`](../../ynara.config.json).

El alias (`conversacional` o `agente`) es la identidad del modelo: cada
proveedor de IA lo traduce a su modelo concreto
([ADR-028](../architecture/adrs/ADR-028-inferencia-por-api.md)).

## Tabla resumen

| Modo | Alias de modelo | Capas de memoria | Tools | Tono |
|------|-----------------|------------------|-------|------|
| Productividad | `agente` | semantic, episodic, procedural | calendar, reminder, memory, task | neutro-eficaz |
| Estudio | `conversacional` | semantic, episodic, procedural | — | encouragement |
| Bienestar | `conversacional` | procedural, semantic | — | casual-empatico |
| Vida | `conversacional` | semantic, episodic (sin los resúmenes sensibles), procedural | — | casual-rioplatense |
| Memoria | `agente` | episodic, semantic, procedural | memory | neutro-eficaz |

## Productividad

> Para cerrar loops. Agendar, recordar, ejecutar.

- Alias de modelo: `agente`.
- Lee y escribe memoria.
- Tools: `calendar.*`, `reminder.*`, `memory.*`, `task.*`.
- Tono: directo, eficaz, sin chamuyo. Confirma acciones tomadas.

Ejemplos:
- "Recordame estudiar Cálculo II hoy a las 7 PM."
- "¿Qué tengo agendado mañana?"
- "Anotá que el final de Sistemas es el 4 de junio."

## Estudio

> Para entender, no para hacer la tarea.

- Alias de modelo: `conversacional`.
- Lee memoria semántica + episódica + procedural. No escribe por su cuenta: si la persona
  cuenta un dato que dura (una alergia, una discapacidad), Ynara ofrece recordarlo una vez,
  y se guarda solo si acepta o si lo pide.
- Sin tools — sesión cerrada de tutoría.
- Tono: aliento + claridad. Explicaciones desde lo que el usuario ya
  sabe.

Ejemplos:
- "No entiendo bien teorema del valor medio."
- "Tomame un quiz de 5 preguntas sobre lo último."

## Bienestar

> Para descomprimir. Acompañar sin terapizar.

- Alias de modelo: `conversacional`.
- Lee memoria procedural + semántica. No escribe ni ofrece recordar: guarda un dato solo si
  la persona lo pide.
- Sin tools.
- Tono: cálido sin pegote. **Prohibido** consejos clínicos, prohibido
  diagnosticar, prohibido moralizar.

Reglas duras:
- Si el usuario menciona ideación suicida, autolesión o crisis aguda,
  Ynara entrega **las líneas de ayuda del protocolo de crisis** y sigue
  ahí: si la persona quiere seguir hablando, la charla sigue. Nunca actúa
  como reemplazo de profesional. El protocolo corre en código antes del
  modelo, en los cinco modos (`apps/backend/app/llm/crisis/`).
- TODO: revisión legal del texto del protocolo.

## Vida

> Charla cotidiana, recomendaciones livianas.

- Alias de modelo: `conversacional`.
- Lee memoria semántica + episódica + procedural. De la episódica no lee los resúmenes
  sensibles: los de Bienestar y los de una charla con una crisis. No escribe por su cuenta:
  ofrece recordar un dato que dura, igual que Estudio.
- Sin tools: el alias `conversacional` solo lee memoria; las acciones
  (calendar incluido) las maneja el alias `agente` en Productividad
  ([ADR-028](../architecture/adrs/ADR-028-inferencia-por-api.md),
  que mantiene la separación de roles de ADR-002).
- Tono: casual rioplatense. Voseo, modismos, sin afectación.

Ejemplos:
- "Qué hago para comer hoy."
- "Recomendame una serie corta."

## Memoria

> Para recordar lo que se dijo. Recall explícito.

- Alias de modelo: `agente`.
- Lee y escribe memoria (las 3 capas).
- Tool: `memory.*`.
- Tono: neutro-eficaz, cita textual cuando aplica.

Ejemplos:
- "¿Qué te dije la semana pasada sobre el trabajo?"
- "Borrame todo lo que tengas sobre [tema]."

## Cambio de modo

- Modo automático ([ADR-035](../architecture/adrs/ADR-035-modo-automatico-por-pedido.md)):
  si el cliente manda `mode: "auto"`, el backend elige el modo de cada mensaje con
  una llamada corta al alias `conversacional`, con el modo anterior como pista. Una
  señal de crisis va a Bienestar sin pasar por el modelo. Si el clasificador falla,
  sigue el modo anterior o, si no hay, Vida. La respuesta dice qué modo respondió, y
  un cambio de modo abre otra conversación. Si algún modo tiene un modelo propio, la misma
  llamada dice si el mensaje es delicado, y lo delicado lo contesta el modelo base
  ([ADR-044](../architecture/adrs/ADR-044-un-modelo-por-modo.md)). El clasificador está prendido por defecto
  (`MODE_CLASSIFIER_ENABLED`; el chat está siempre en «Automático»): apagado, `auto` sigue el modo anterior o
  Vida, una crisis igual va a Bienestar, y `GET /v1/modes` dice si la web puede ofrecer
  «Automático».
- Después de una crisis, la conversación sigue en su modo (Bienestar, si la crisis llegó
  con «Automático») hasta que termina (se cierra o queda inactiva), sin clasificar los
  mensajes siguientes. Elegir un modo o empezar otra conversación sale de ahí. Una
  conversación sin crisis puede pasar a otro modo
  ([ADR-038](../architecture/adrs/ADR-038-automatico-sigue-el-hilo.md) D1).
- Un cambio de modo de «Automático» lleva al modo nuevo los últimos 3 intercambios de la
  conversación, recortados, para que «dale, agendalo» o «mejor a las 11» se entiendan. Nunca
  desde ni hacia Bienestar ni desde una conversación que tuvo una crisis (ADR-038 D2).
- El usuario puede cambiar de modo explícitamente desde la UI.
- Los modos sin la agenda (Estudio, Bienestar, Vida y Memoria) no
  agendan: si el usuario pide agendar o anotar algo, o que le recuerden
  algo más adelante, dicen que no lo hicieron (ADR-038 D3). Si el modo lo
  eligió «Automático», piden que se lo repita («Pedímelo de nuevo y lo
  hago.») y el pedido repetido va a Productividad; si no, que elija
  Productividad en el botón de modo. Bienestar no promete nada («Eso no
  lo hice: desde acá no agendo.»). Nunca dicen que lo agendaron.
  En Bienestar, si hay señales de crisis, primero va el protocolo.
- El cambio se logea: el modo es contexto y queda en memoria
  episódica de la sesión.

## Agregar un modo nuevo

Cualquier modo nuevo requiere:
1. ADR aprobado.
2. Entrada en `ynara.config.json[modes]`.
3. Sección en este archivo.
4. Tests de tono/comportamiento.

Ver `.claude/skills/add-new-mode/SKILL.md` para el procedimiento.
