# ADR-038: El modo automático sigue el hilo: la crisis se queda en Bienestar y un cambio de modo lleva los últimos intercambios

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

### D1 — Después de una crisis, la conversación sigue en Bienestar

Un pedido `auto` cuyo `session_id` es una sesión de Bienestar abierta que tuvo una
respuesta a una crisis sigue en Bienestar sin llamar al clasificador, hasta que esa
conversación termina (se cierra o pasa `SESSION_IDLE_CLOSE_MINUTES` sin turnos). Ahí el
mensaje siguiente abre otra conversación y se clasifica como cualquiera.

- **La marca es la respuesta guardada**, no una columna nueva: un turno del modelo de la
  sesión que da una línea de ayuda del protocolo (`is_crisis_reply`, la respuesta fija o la
  del modelo que siguió la regla del prompt). Es la misma marca que pone el resumen
  episódico como sensible (ADR-030 D6). Sin migración.
- **Un Bienestar sin crisis puede seguir de largo**: si la sesión no tuvo esa respuesta, el
  clasificador elige como siempre, y una charla de bajón que pasa a pedir una película va a
  Vida.
- **Salir es de la persona**: un modo explícito no se clasifica (ADR-035 D1) y no pasa por
  esta regla.
- Se mira la sesión entera, no una ventana: la marca dura toda la conversación. Las sesiones
  de Bienestar son cortas (cierran por inactividad) y descifrar sus turnos es barato.
- **Sin log** (ADR-030 D7, regla 4a): seguir en Bienestar por esta regla no deja rastro, y el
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
  modos es Bienestar, no se lleva nada. Tampoco si alguno de los intercambios traídos es una
  respuesta a una crisis (una crisis dicha en un modo elegido a mano).
- **Solo dentro de la misma conversación**: si la sesión anterior ya terminó (cerrada o
  inactiva), el turno empieza una conversación nueva y no lleva nada.
- **Costo acotado**: 3 intercambios, cada mensaje recortado a 600 caracteres (con «…» al
  final): a lo sumo unos 3600 caracteres, unos 1000 tokens. El router los recorta además al
  presupuesto del alias, como cualquier historial.
- El cliente ya manda el `session_id` de la sesión anterior (lo adopta de cada respuesta):
  no hay campo nuevo.

### D3 — Los modos sin agenda no mandan a cambiar de modo

Los prompts de Estudio, Bienestar, Vida y Memoria dejan de decir «cambiá a modo
Productividad». Ante un pedido de agendar, anotar o recordar, el modelo dice que no lo hizo
y pide que se lo repitan, en corto: «Eso no lo hice: desde esta respuesta no agendo.
Pedímelo de nuevo y lo hago.» El pedido repetido lo clasifica `auto` y va a Productividad;
con D2, además, llega con el contexto de la charla. El guard de la falsa confirmación
sigue: nunca dice que lo agendó o lo anotó.

## Relación con ADR-035

- **D3:** se cumple lo que pedía («los turnos siguientes de una persona en crisis tienen que
  seguir en Bienestar»): con `auto`, la conversación sigue en Bienestar hasta que termina
  (D1 de este ADR). Antes dependía de que el clasificador eligiera Bienestar otra vez.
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
- Después de una crisis, un pedido de agenda en la misma conversación no se ejecuta: el
  modo es Bienestar, que no tiene tools. La persona lo puede pedir eligiendo el modo, o
  cuando la conversación termina.
- Regenerar el primer turno de una sesión que nació de un cambio de modo no vuelve a traer
  los intercambios: el pedido regenerado ya no sabe de qué sesión vino.
- Una sesión de Bienestar larga descifra todos sus turnos en cada mensaje `auto` para buscar
  la marca.
