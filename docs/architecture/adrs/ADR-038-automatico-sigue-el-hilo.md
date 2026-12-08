# ADR-038: El modo automático sigue el hilo: tras una crisis la conversación se queda en su modo y un cambio de modo lleva los últimos intercambios

## Estado

Aceptado (2026-12-08, dueño del producto)

Enmienda [ADR-035](./ADR-035-modo-automatico-por-pedido.md) D3 (los turnos después de una
crisis) y D5 (el hilo en un cambio de modo). El resto de ADR-035 sigue como está. (El
número 037 lo usa el ADR de adjuntos en el chat, en otra rama.)

## Fecha

2026-12-08

## Contexto

El dueño del producto decidió que el chat está siempre en «Automático»: el backend elige el
modo de cada mensaje (ADR-035) y la persona casi nunca elige uno. Con eso, tres cosas de
ADR-035 dejan de alcanzar:

- **Después de una crisis, el mensaje siguiente puede salir de Bienestar.** D3 manda una
  crisis a Bienestar sin clasificar, pero el mensaje siguiente se vuelve a clasificar, con
  Bienestar solo como pista. Un «gracias, ¿me recomendás una peli?» va a Vida. D3 decía que
  los turnos siguientes de una persona en crisis «tienen que seguir en Bienestar», y el
  código no lo cumplía.
- **Un cambio de modo corta el hilo.** D5 abre otra sesión por modo y el modelo no ve los
  turnos de la anterior. Con «Automático» siempre prendido, el cambio pasa varias veces por
  conversación y rompe lo más común: charlar en Vida y después «dale, agendalo», o agendar
  en Productividad y después «mejor a las 11».
- **Los prompts de los modos de charla mandan a cambiar de modo a mano** («cambiá a modo
  Productividad»), algo que con «Automático» nadie hace.

## Decisión

### D1 — Después de una crisis, la conversación sigue en su modo

Un pedido `auto` cuyo `session_id` es una sesión abierta que tuvo una respuesta a una
crisis sigue en el modo de esa sesión sin llamar al clasificador, hasta que la
conversación termina (se cierra o pasa `SESSION_IDLE_CLOSE_MINUTES` sin turnos). Ahí el
mensaje siguiente abre otra conversación y se clasifica como cualquiera.

- **Vale para cualquier modo.** Con `auto`, una crisis va a Bienestar (D3 de ADR-035) y la
  sesión queda en Bienestar. Con un modo elegido a mano, la crisis queda en ese modo (D7 de
  ADR-030), y si después la persona vuelve a «Automático», la conversación sigue ahí: el
  clasificador no la mueve.
- **La marca es la respuesta guardada**, no una columna nueva: un turno del modelo de la
  sesión que da una línea de ayuda del protocolo (`is_crisis_reply`). Cuenta la respuesta
  fija del protocolo y también una que escribió el modelo siguiendo la regla del prompt.
  Es la misma marca que pone el resumen episódico como sensible (ADR-030 D6). Sin
  migración. Reconoce los números con guiones Unicode y con el formato internacional
  (`+54 9 11 …`).
- **La marca no se borra**: regenerar o editar (`drop_last_turns`) un intercambio cuya
  respuesta es de una crisis da 409 con el código `turn_not_replaceable`, sin llamar al
  modelo ni borrar nada. El código no dice por qué (ADR-030 D7). Un turno de crisis que
  reemplaza deja otra respuesta del protocolo, así que sigue permitido.
- **Una sesión sin crisis puede seguir de largo**: el clasificador elige como siempre, y
  una charla de bajón en Bienestar que pasa a pedir una película va a Vida.
- **Salir es de la persona**: un modo explícito no se clasifica (D1 de ADR-035) y no pasa
  por esta regla. «Nueva conversación», o abrir otra conversación de la lista, también
  sale: el pedido llega sin ese `session_id` o con el de otra sesión, y la retención es
  de la sesión. Es un límite aceptado: la retención acompaña a la conversación, no a la
  persona.
- **Costo**: se miran solo los turnos del modelo de la sesión, del más viejo al más
  nuevo, y se descifran de a uno hasta la primera respuesta a una crisis. Sin crisis, se
  descifran todos en cada mensaje `auto`; las sesiones cierran por inactividad, así que
  son cortas. La inactividad de la sesión se mira una sola vez por turno.
- **Sin log** (ADR-030 D7, regla 4a): seguir en el modo por esta regla no deja rastro, y el
  clasificador, que es el que loguea el modo elegido, no corre.

### D2 — Un cambio de modo lleva los últimos 3 intercambios

D5 sigue: una sesión por modo, así la marca de sensible y el resumen episódico siguen
siendo correctos. Lo que cambia: cuando un pedido `auto` abre otra sesión porque el modo
elegido no es el de la sesión del `session_id`, el primer turno de la sesión nueva recibe,
como historial de solo lectura, los últimos 3 intercambios (persona y Ynara) de la
anterior.

- **Solo lectura**: es contexto para el modelo. No se copia a la sesión nueva, no se
  consolida otra vez y no cambia el resumen de ninguna de las dos.
- **Solo el primer turno**: desde el segundo, la sesión nueva tiene su propio historial,
  que ya incluye el pedido que trajo el cambio y su respuesta.
- **Nunca desde ni hacia Bienestar** (contención de lo sensible): si alguno de los dos
  modos es Bienestar, no se lleva nada. Tampoco si la sesión anterior tuvo alguna vez una
  respuesta a una crisis (la misma marca de D1), aunque no esté entre los intercambios
  traídos.
- **Solo dentro de la misma conversación**: si la sesión anterior ya terminó (cerrada o
  inactiva), el turno empieza una conversación nueva y no lleva nada.
- **Costo acotado**: 3 intercambios, cada mensaje recortado a 600 caracteres (con «…» al
  final): a lo sumo unos 3600 caracteres, unos 1000 tokens. El router los recorta además al
  presupuesto del alias, como cualquier historial.
- El cliente ya manda el `session_id` de la sesión anterior (lo adopta de cada respuesta):
  no hay campo nuevo.

### D3 — Los modos sin agenda no mandan a cambiar de modo a ciegas

Los prompts de Estudio, Bienestar, Vida y Memoria dejan de decir «cambiá a modo
Productividad». Ante un pedido de agendar, anotar o recordar, el modelo dice que no lo
hizo, en corto, y lo que sigue depende de si repetir el pedido lo va a llevar a
Productividad:

- **El turno vino de «Automático» y lo eligió el clasificador** (Estudio, Vida, Memoria):
  «Eso no lo hice: desde esta respuesta no agendo. Pedímelo de nuevo y lo hago.» El pedido
  repetido se vuelve a clasificar y va a Productividad; con D2, además, llega con el
  contexto de la charla.
- **Si no** (un modo elegido a mano, el clasificador apagado o la conversación retenida por
  D1): «Eso no lo hice: desde este modo no agendo. Elegí Productividad en el botón de modo
  y pedímelo ahí.» Repetirlo volvería al mismo modo, y prometerlo sería falso.
- **Bienestar** no promete nada, con o sin «Automático»: «Eso no lo hice: desde acá no
  agendo.» Después de una crisis la conversación se queda ahí (D1), y no se le pide a la
  persona que se ocupe del modo.

El backend lo resuelve por turno: el endpoint marca si el modo lo eligió el clasificador
(`ChatRequest.auto_routed`) y el ensamblado del prompt (`load_prompt`) elige la variante.
Son dos variantes fijas por modo, cada una estable para la cache de prefijos del
proveedor. El guard de la falsa confirmación sigue en todas: nunca dice que lo agendó o
lo anotó.

## Relación con ADR-035

- **D3:** se cumple lo que pedía («los turnos siguientes de una persona en crisis tienen que
  seguir en Bienestar»): con `auto`, la conversación sigue en su modo, Bienestar si la
  crisis entró por `auto`, hasta que termina (D1 de este ADR). Antes dependía de que el
  clasificador eligiera Bienestar otra vez.
- **D5:** sigue una sesión por modo; el costo «el modelo no ve los turnos de la
  conversación anterior» baja a «ve los últimos 3 intercambios, salvo con Bienestar» (D2 de
  este ADR). ADR-030 D1 y D5 siguen siendo el camino para el hilo completo.

## Consecuencias positivas

- «Dale, agendalo» y «mejor a las 11» funcionan después de un cambio de modo.
- Una persona en crisis no sale de Bienestar porque el clasificador leyó un mensaje corto.
- Sin migraciones ni campos nuevos en el contrato.
- Lo que se dijo en Bienestar sigue sin salir de su sesión.

## Consecuencias negativas

- Los mensajes traídos van al proveedor otra vez, en otro modo: más tokens por cambio de
  modo (a lo sumo unos 1000) y lo dicho en un modo de charla llega a uno con tools.
- Después de una crisis, un pedido de agenda en la misma conversación no se ejecuta si el
  modo retenido no tiene tools (Bienestar). La persona lo puede pedir eligiendo el modo,
  con «Nueva conversación» o cuando la conversación termina.
- «Nueva conversación» u otra conversación de la lista salen de la retención: es de la
  sesión, no de la persona.
- Regenerar o editar un intercambio con una respuesta a una crisis da 409: la persona lo
  manda como mensaje nuevo.
- Regenerar el primer turno de una sesión que nació de un cambio de modo no vuelve a traer
  los intercambios: el pedido regenerado ya no sabe de qué sesión vino.
- Una sesión larga sin crisis descifra todas las respuestas del modelo en cada mensaje
  `auto` para buscar la marca.
