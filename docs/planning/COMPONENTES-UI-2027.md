# Librería de componentes: plan para ir tachando

> Hecho el 2026-12-29 sobre `main` en `c836e3b1`. Acompaña a
> [MEJORAS-APP-2027.md](./MEJORAS-APP-2027.md): aquella lista dice **qué** le falta a la app; esta,
> **con qué piezas** se construye. Donde se cruzan, acá va el número de allá (MEJ-xx).
>
> **Cómo se armó:** recorrido en el navegador con datos de prueba (compu y celular), relevamiento de
> los imports de `apps/web`, lectura de los contratos de eventos y memoria, y de
> [DESIGN.md](../../DESIGN.md).

## De dónde partimos

Las pantallas tienen buena identidad, pero lo que se abre adentro es pobre y cada una resuelve los
detalles a su manera:

- **La hoja de un evento son dos o tres renglones** y, en compu, un panel vacío. No se puede editar.
- **Todos los recuerdos se ven iguales** en la lista. Las costumbres muestran solo su nombre («Foco
  horario») y hay que abrirlas para saber qué dicen.
- **Un evento se dibuja de 13 maneras y un recuerdo de 9,** sin una pieza común.
- **Las piezas más usadas son solo una clase de CSS:** botón, campo, chip, interruptor, fila, vacío.
  Lo accesible se repite a mano: el campo con error, en 6 archivos.
- **No existen** selector de fecha, menú, globo ni lista desplegable reutilizables. «Cuándo» y
  «Duración» son los controles del sistema, y hay 15 ayudas hechas con `title=`, que no aparecen al
  tocar ni al llegar con teclado.
- **Conviven dos kits.** Del anterior quedan unos 78 archivos que el diseño nuevo no usa.

## Cómo leerla

- `[x]` cuando esté mergeado **y** mirado en compu, celular, Marfil y Noche.
- **Tamaño:** chico, medio o grande. **Back** = necesita backend. Sin esa marca alcanza con la web.
- **DISEÑO** = se aparta de `DESIGN.md` y espera la decisión que se nombra al lado.
- Las rutas son desde `apps/web/src/`, salvo las que empiezan con `apps/` o `packages/`.

## Orden propuesto

| Fase | Qué deja | Ítems |
|---|---|---|
| 0 | Reglas, catálogo y prueba de la librería de base | KIT-01 a KIT-03 |
| 1 | Piezas básicas como componentes | KIT-04 a KIT-12 |
| 2 | Lo que flota: ayudas, menús, desplegables | KIT-13 a KIT-17 |
| 3 | Fecha, hora y repetición | KIT-18 a KIT-22 |
| 4 | **Eventos** | KIT-23 a KIT-31 |
| 5 | **Recuerdos** | KIT-32 a KIT-40 |
| 6 | Piezas nuevas para lo que viene | KIT-41 a KIT-47 |
| 7 | Sacar el kit anterior | KIT-48 a KIT-50 |

**Camino corto, en curso desde el 29/12:** el PR de `DESIGN.md` (KITD-02 y 04), KIT-23, 25 y 26
(evento) y KIT-32, 34, 35 y 37 (recuerdo). No piden ninguna dependencia ni backend. Editar usa por
ahora los campos que ya tiene el alta; las piezas de la fase 3 los reemplazan después.

---

## Decisiones antes de empezar

- [ ] **KITD-01 · ¿Sumamos una librería de base para lo que flota?** Menús, desplegables y globos
      tienen mucho detalle invisible: teclado, lectores de pantalla, no salirse de la pantalla.
      - **Propuesta:** [Base UI](https://base-ui.com/react/overview/quick-start) solo para eso. Viene
        sin estilos, así que la apariencia sigue siendo nuestra; es MIT, acepta React 19 y entra al
        paquete solo lo que se usa. No tiene calendario: ese lo hacemos nosotros.
      - **Riesgo a probar primero (KIT-03):** nuestras hojas usan el `<dialog>` nativo, que va por
        encima de todo. Un menú abierto desde una hoja puede quedar atrás.
      - **Si no pasa la prueba:** la [API Popover](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using)
        del navegador, sin dependencia. Ubicarla al lado de su botón solo con CSS es posible
        [desde enero de 2026](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-area),
        así que los teléfonos sin actualizar necesitan una alternativa.
      - Instalar pide OK, y es un cambio de stack: lleva ADR.
- [x] **KITD-02 · ¿Las hojas de evento y recuerdo llevan su propia portada?** Un evento abre con la
      superficie de marca en el color de su modo; un recuerdo, sobre Noche profunda. **Sí, solo en
      esas dos hojas** (decidido el 29/12). En `DESIGN.md` cambia §8.1 (un momento de marca por
      pantalla), la lista de usos de `--grad-noche` (§2.6) y la descripción de la hoja del recuerdo
      (§8).
- [ ] **KITD-03 · ¿Los recuerdos pasan de filas a fichas con forma propia?** §5 pide «marca + título +
      un dato» por fila y prohíbe tarjetas dentro de tarjetas. **Propuesta:** fichas en compu,
      agrupadas por tema; filas en celular y al buscar, donde importa más recorrer rápido.
- [x] **KITD-04 · ¿Se edita un evento a mano?** §8 dice que cambiarlo se le pide a Ynara. **Sí, las
      dos formas** (decidido el 29/12): la hoja sigue abriendo en lectura y la acción principal pasa
      de «Listo» a «Editar».
- [ ] **KITD-05 · ¿Dónde vive la librería?** **Propuesta:** en `components/kit/` de la web por ahora.
      `apps/admin` tiene sus propias copias del kit anterior, así que sacar el de la web no lo rompe;
      hay que corregir la frase de su `AGENTS.md` que manda a copiar de ahí. Pasar a `packages/ui`
      cuando dos apps usen de verdad las mismas piezas.

- [ ] **KITD-06 · ¿Sumamos el vistazo en Semana y Mes?** §5 fija dos niveles: la grilla y la hoja. Un
      globo agrega un tercero (KIT-27). **Propuesta:** sí, solo en compu, y con lo mínimo.
- [ ] **KITD-07 · ¿El lugar de un evento se puede abrir en un mapa?** Manda la dirección a otro
      servicio y la regla 4a de `AGENTS.md` no lo contempla (KIT-30). **Propuesta:** por ahora no;
      alcanza con «Copiar dirección».

KITD-02, 03, 04 y 06 cambian `DESIGN.md`, que es un `.md` de la raíz: cada una va en un PR propio, con
OK, junto con el ítem que la usa.

---

## Fase 0 — Base

- [ ] **KIT-01 · Regla de pieza terminada.** Una pieza entra al kit con: estados normal, foco,
      apretado, deshabilitado, cargando y error (los que apliquen); Marfil y Noche; 375 y 1440 px;
      letra grande; menos movimiento; teclado; y su test. Va en `apps/web/AGENTS.md`. Chico.
- [ ] **KIT-02 · Catálogo del kit.** `/test-ds` muestra solo piezas viejas y no existe en producción.
      Rehacerlo con las del kit nuevo, todos sus estados y un botón de tema. Sirve para revisar sin
      armar datos y para comparar capturas. `app/test-ds/page.tsx`. Medio.
- [ ] **KIT-03 · Prueba de Base UI** en una rama descartable: un menú y un desplegable abiertos
      dentro de una hoja, con teclado, celular y lector de pantalla, midiendo cuánto suma al paquete.
      Decide KITD-01. Chico.

## Fase 1 — Piezas básicas

Pasar de clase a componente **sin cambiar cómo se ve**. Un PR por grupo.

- [ ] **KIT-04 · `Button`** con variantes, ícono y estado (normal, cargando, listo) sin cambiar de
      ancho. Hoy `y-btn` está escrito a mano en más de 20 archivos. Es MEJ-61. Medio.
- [ ] **KIT-05 · `Field`, `Input` y `Textarea`:** etiqueta, ayuda, error y contador ya conectados
      para lectores. Reemplaza la copia de 6 archivos. Base de MEJ-16 y MEJ-64. Medio.
- [ ] **KIT-06 · `Chip` y `ChipGroup`:** elegir uno, elegir varios, quitar. Que se note si es uno o
      varios (MEJ-40). Chico.
- [ ] **KIT-07 · `Switch`, `Checkbox` y `Radio`.** Hoy hay dos interruptores distintos.
      `features/profile/components/vos/parts.tsx:110`, `features/today/nuevo/TaskSheet.tsx:156`. Chico.
- [ ] **KIT-08 · `Row` y `RowList`:** ícono o nodo, título, dato y acción, con filetes solo entre
      filas. Hoy se arma a mano en 7 lugares. Medio.
- [ ] **KIT-09 · `EmptyState`:** qué pasa, por qué y una sugerencia para tocar. Hay 6 armados a mano.
      La sugerencia va siempre que haya algo útil para proponer, así ninguna pantalla queda vacía
      (MEJ-35). Excepciones de `DESIGN.md` §8: el abanico vacío y la memoria en pausa. Chico.
- [ ] **KIT-10 · `LoadError`** con «Reintentar». Hoy tiene tres aspectos distintos. Chico.
- [ ] **KIT-11 · `Skeleton`** con la forma de lo que llega: fila, ficha, hilo y hoja. Hay 4 armados a
      mano y otras pantallas dicen «Trayendo…». Parte de MEJ-36. Chico.
- [ ] **KIT-12 · `Meter`:** uso del plan y armado del día. Hoy es privado de
      Vos. `features/profile/components/vos/VosUsage.tsx:47`. Chico.

## Fase 2 — Lo que flota

- [ ] **KIT-13 · `Tooltip`** con el atajo de teclado, en lugar de los 15 `title=`. En pantallas
      táctiles no aparece: ahí el nombre tiene que leerse sin ayuda. Chico.
- [ ] **KIT-14 · `Menu`:** uno solo para elegir modo y para repetir una respuesta, hoy dos copias con su
      propio teclado. `components/frame/ModePicker.tsx:178`,
      `features/chat/components/RepeatMenu.tsx:95`. Medio.
- [ ] **KIT-15 · `Popover`:** el vistazo de un evento, el calendario chico y citar en el chat. En
      celular se vuelve hoja. Medio.
- [ ] **KIT-16 · `Select` y `Combobox`** en lugar del desplegable del sistema; el segundo, con
      búsqueda. En celular se abren como hoja. Medio.
- [ ] **KIT-17 · Menú de acciones** con click derecho, o apretando largo en el celular, sobre un
      evento, un pendiente, un recuerdo o una charla. Siempre repite algo que también está a la
      vista. Se construye acá, pero en eventos entra después de KIT-26, que trae esas acciones. Medio.

## Fase 3 — Fecha, hora y repetición

Van después de MEJ-01: usan el mismo lector de fechas.

- [ ] **KIT-18 · `CalendarPicker`:** mes chico con hoy marcado, días con algo agendado, flechas y
      teclado. Reusa la cuenta de semanas de `features/agenda/nuevo/grid.ts`. Medio.
- [ ] **KIT-19 · `WhenField`:** escribís «el jueves a las 10» o elegís Hoy, Mañana o La semana que
      viene, y se ve lo que entendió. Para eventos, pendientes y recordatorios (MEJ-21, 22 y 28).
      Medio.
- [ ] **KIT-20 · `TimePicker`** de a 15 minutos, que también acepta escribir. Chico.
- [ ] **KIT-21 · `DurationField`:** 30 min, 1 h, 2 h, otra. Muestra a qué hora termina. Hoy el máximo
      es 3 horas. `features/agenda/nuevo/NewEventSheet.tsx:22`. Chico.
- [ ] **KIT-22 · `RepeatField`:** nunca, todos los días, de lunes a viernes, días sueltos, hasta
      cuándo. La regla ya se lee en palabras con `repeatLabel` (recordatorios): reusarla. Base de MEJ-23 y MEJ-24. Medio.

## Fase 4 — Eventos

- [ ] **KIT-23 · Una sola descripción de evento** para todas las vistas: hora en palabras, modo, si ya
      pasó, si se pisa, si es de Google. Hoy cada una de las 13 formas la calcula a su modo. No cambia
      nada a la vista. Medio.
- [ ] **KIT-24 · `EventItem` en tres tamaños:** mínimo (Mes), renglón (hilo, buscador, chat) y ficha
      (pila, «Lo próximo»). Las grillas conservan su bloque. Medio.
- [ ] **KIT-25 · La hoja de un evento.** `features/agenda/nuevo/EventSheet.tsx`. Medio. **DISEÑO:**
      KITD-02 y KITD-04.
      - **Portada** en el color del modo: cuándo, cuánto falta, título y lugar.
      - **«Ese día»:** lo de antes, este evento y lo de después en el hilo, con los ratos libres.
      - **Acciones:** Mover, Duplicar y «Prepararme», que abre el chat con el pedido escrito, sin
        mandarlo.
      - **Datos solo si dicen algo:** cada cuánto se repite, en palabras (`repeatLabel`); el aviso, si este
        dispositivo lo va a recibir.
      - **Estados propios:** ya pasó, todo el día, varios días, de Google (no se edita), sin modo.
- [ ] **KIT-26 · Editar, mover y duplicar en la misma hoja.** Arranca con los campos del alta y después
      suma KIT-18 a KIT-22. Una serie se edita entera, sin tocar la fecha. Es MEJ-19. Medio.
- [ ] **KIT-27 · Vistazo.** En compu, un click en un bloque de Semana o Mes abre un globo con lo
      esencial y «Editar» o «Abrir», sin tapar la semana. En celular va directo a la hoja. Usa
      KIT-15. Medio.
      **DISEÑO:** KITD-06.
- [ ] **KIT-28 · Aviso de choque** al crear, mover y mirar: «Se pisa 15 minutos con…», y el próximo
      rato libre. Al mirar sale con KIT-25. Al crear o mover hay que pedir los eventos de la fecha
      elegida, que puede no estar cargada, y buscar huecos en cualquier día: `firstGap` hoy solo mira
      el actual. `features/agenda/nuevo/day.ts:328`. Medio.
- [ ] **KIT-29 · Borrar o mover una sola fecha de una serie.** Borrar ya lo permite el backend.
      Cambiar solo una no: necesita **back**. Antes, probar series de día completo y reglas mal
      escritas. `packages/core/src/features/agenda/expand.ts`. Es MEJ-24. Medio.
- [ ] **KIT-30 · Sacar un evento de Ynara:** descargarlo para otro calendario, copiarlo como texto y
      copiar la dirección. Abrirla en un mapa espera a KITD-07. Chico.
- [ ] **KIT-31 · Notas y enlace de la reunión** en los eventos creados en Ynara. No existen en el
      modelo: lleva migración. Medio, **back**. Los de Google son otra discusión: el lugar, la
      descripción y los invitados no se traen a propósito, para pedir solo lo necesario
      ([ADR-041](../architecture/adrs/ADR-041-google-calendar-de-solo-lectura.md)). Sumarlos cambia
      esa decisión, y los invitados son datos de terceros.

## Fase 5 — Recuerdos

Ninguno de estos puntos cambia las tablas de memoria, salvo donde lo dice.

- [ ] **KIT-32 · Una sola descripción de recuerdo** para la red, la lista, la hoja, el chat y el
      buscador. Las costumbres se leen con su valor: «Foco horario: a la mañana», no solo la
      clave. `packages/core/src/features/memory/detail-presenter.ts:153`,
      `features/memory/net.ts:82`. Medio.
- [ ] **KIT-33 · Tres fichas, una por tipo.** **DISEÑO:** KITD-03. Medio.
      - **Hecho:** la frase, grande.
      - **Momento:** la fecha primero, como una entrada de diario.
      - **Costumbre:** qué hace y qué tan presente la tiene Ynara, en palabras: nunca un porcentaje,
        ni diamantes como puntaje (§9). El dato baja con el tiempo si no la vuelve a notar; ya llega
        a la web y no se muestra.
- [ ] **KIT-34 · La hoja de un recuerdo.** `features/memory/components/MemorySheet.tsx`. Medio.
      **DISEÑO:** KITD-02.
      - **Portada** sobre Noche profunda, con el recuerdo y sus vecinos de la red.
      - **Los recuerdos vecinos,** para saltar de uno a otro, cada uno con su porqué («Estudio»,
        «Misma charla»): el vínculo sale de palabras clave y de la charla, no de una relación más
        profunda. Uno sensible no aparece en los de otro.
      - **De dónde salió:** «Abrirla», si la charla está en este dispositivo; si no, lo dice.
      - **«Lo tuve a mano en 2 respuestas»,** contado en este dispositivo. No dice «lo usé», porque no
        se sabe. Las costumbres no lo llevan: su referencia no se guarda.
      - **Charlar** sobre ese recuerdo, sin mandar nada hasta que la persona lo haga.
- [ ] **KIT-35 · El recuerdo sensible,** con su propio diseño: sin temas ni vecinos y con la fecha
      después de la cual se borra solo, en lugar de la cantidad de días. Se cuenta desde que se
      guardó (`created_at`), no desde cuándo pasó. Chico. **DISEÑO:** §12 dice «se borra a los N
      días»; va en el PR de KITD-02.
- [ ] **KIT-36 · La lista por tema o por fecha,** con encabezados que quedan fijos y cuántos hay en
      cada uno. Va con MEJ-08, para que estén todos. `features/memory/components/MemoriaView.tsx:523`.
      Medio.
- [ ] **KIT-37 · Corregir una costumbre.** El backend ya lo permite y la web no lo ofrece. Primero las
      que tienen un solo dato de texto. Los momentos siguen sin poder corregirse (DEC-04). Chico.
- [ ] **KIT-38 · «Deshacer» al olvidar.** Hoy es definitivo. Esperar unos segundos antes de mandar el
      borrado, como en Agenda. Si se cierra la app en ese rato se intenta borrar igual, sin garantía:
      hay que sumarle `keepalive` al pedido y decidir si ese riesgo se acepta en un recuerdo.
      `packages/core/src/features/memory/api.ts:238`. Medio.
- [ ] **KIT-39 · Nombres de tema que no pisen puntos** en la red. «Cómo estás» queda encima de un
      nodo en compu y en celular. `features/memory/components/MemoryNet.tsx`. Chico.
- [ ] **KIT-40 · Vínculos con sentido.** Unir recuerdos por parecido real y no por palabra clave.
      Chico en la web, medio en **back**; lee tablas sagradas, así que pasa por esa regla.

## Fase 6 — Piezas para lo que viene

Cada una se hace **cuando la use una pantalla**, no antes.

- [ ] **KIT-41 · `Checklist`:** ítems adentro de un pendiente, para sumar, tildar y ordenar.
      Habilita IDEA-09. Medio, **back** para guardarlos.
- [ ] **KIT-42 · `SwipeRow`:** deslizar para completar o posponer en el celular, con botón
      equivalente. Parte de MEJ-65. Medio.
- [ ] **KIT-43 · `Banner`:** sin conexión, memoria en pausa, límite del día. Uno solo a la vez. Base de
      MEJ-37. Chico.
- [ ] **KIT-44 · `Confirmable`:** lo que Ynara propone crear, para revisar y aceptar de a uno o
      todo junto. Habilita IDEA-02, 03 y 04. Medio.
- [ ] **KIT-45 · `DueCard`:** un vencimiento, con cuánto falta, monto opcional y la fuente oficial.
      Habilita IDEA-01. Chico.
- [ ] **KIT-46 · `WeekStrip`:** la semana en siete columnas chicas con lo ocupado de cada día. Para
      el resumen semanal (IDEA-10). Medio.
- [ ] **KIT-47 · `Disclosure` y `Tabs`:** mostrar más y separar secciones. Para Vos (MEJ-17) y los
      pasos del chat. Chico.

## Fase 7 — Sacar el kit anterior

- [ ] **KIT-48 · Pasar lo que falta al kit nuevo:** bienvenida, borrar cuenta, borrar memoria,
      instalar, atajos del chat y la pantalla de error. Usan las piezas de la fase 1. Cierra MEJ-18 y
      parte de MEJ-36. Medio.
- [ ] **KIT-49 · Decidir que no se vuelve atrás.** El diseño anterior sigue detrás de un interruptor.
      Borrarlo quita esa salida: necesita OK. Chico.
- [ ] **KIT-50 · Borrar lo que queda sin uso:** unos 78 archivos y 7.700 líneas, más las ramas viejas
      de los archivos mixtos. 41 tests los importan: los que prueban algo que sigue vivo se pasan,
      no se borran. Antes, mover el aviso de IA que hoy vive en
      `features/chat/components/ChatComposer.tsx:114`. En varios PRs, por pantalla. Grande.

---

## Lo que no conviene

- **Traer una librería con estilos** (Material, Chakra, los de shadcn tal cual). La identidad es de lo
  mejor que tiene la app y habría que pelear contra sus estilos.
- **Hacer las 50 piezas antes de usarlas.** Cada fase cierra con una pantalla que mejora.
- **Mostrar números internos:** importancia de un recuerdo, porcentaje de confianza. No le dicen nada
  a la persona.
- **Mover piezas a `packages/ui` ahora.** Es trabajo sin nada que se note.

## Cómo se controla

- Test de cada pieza con teclado y nombre accesible; los guardas de contraste y de degradados que ya
  existen; axe en las pantallas que cambian.
- Capturas del catálogo en Marfil y Noche para ver qué cambió. Hoy no hay ninguna comparación.
- Revisión en un agente aparte contra `DESIGN.md` y la
  [guía de interfaz](../../.claude/skills/ynara-interfaz/SKILL.md).

## Falta comprobar

- Si un menú se ve por encima de una hoja abierta (KIT-03).
- Cuánto suma Base UI al paquete: no lo medimos.
- El conteo de archivos sin uso sale de seguir los imports, sin haber borrado nada para probarlo.
- Las costumbres reales: su clave y su valor los escribe el modelo y pueden no leerse tan bien como
  los de prueba.
