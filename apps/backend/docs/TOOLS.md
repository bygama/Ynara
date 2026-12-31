# TOOLS.md — Catálogo de tools que puede llamar el alias `agente`

> Por cada tool: nombre, descripción, parámetros (con Pydantic
> schema), modos donde está habilitada, ejemplo de invocación JSON,
> errores posibles.

## Convenciones

- Naming: `namespace.action` (snake_case en ambos).
- En la API del proveedor el punto no entra: cada `.` viaja como `__`
  (`calendar__create_event`) y se revierte al parsear la respuesta
  (`app/llm/clients/providers/_tool_names.py`, ADR-028 D3). Por eso el
  nombre no puede traer `__` ni un `_` justo antes del `.`, y mapeado
  tiene que cumplir `^[a-zA-Z0-9_-]{1,64}$`;
  `tests/llm/test_provider_tool_names.py` lo verifica con todas las tools
  del código.
- Cada tool tiene su schema Pydantic en
  `app/llm/tools/<namespace>.py`.
- Una tool no debe tener efectos colaterales fuera de los explícitos
  en su contrato.
- Tools siempre son **idempotentes cuando es posible** (ej: setear
  un recordatorio con la misma key no crea duplicados).
- Errores estructurados, no excepciones que escapen al modelo:
  `{ "error": { "code": "...", "message": "..." } }`.

## Tools disponibles

> **Estado**: `calendar.*`, `task.*` y `reminder.*` están **implementados de verdad** y,
> desde **ADR-022**, se ejecutan **SÍNCRONOS en el chat de producción** (modo
> `productividad`): cuando el alias `agente` llama `calendar.create_event` /
> `task.create_task` / `reminder.set` durante un turno, la tool ESCRIBE en
> `calendar_events` / `tasks` /
> `reminders` dentro del turno (atómico con su commit) y el modelo confirma la acción en su
> respuesta. `reminder.*` tiene además un scheduler (`dispatch_due_reminders`, beat 1 min)
> que despacha los recordatorios vencidos y les manda el aviso por Web Push (ADR-042) a
> quien tenga los avisos prendidos en «Vos»; el modelo no sabe si los tiene, así que no
> promete que el aviso llegue.
> `memory.*` está **implementado** (M7, mergeado).
>
> **Tres superficies, tres registries** (mismo patrón para `calendar.*` / `task.*` /
> `reminder.*` / `memory.*`):
> - `default_registry()` trae los `calendar.*` / `task.*` / `reminder.*` como **stubs
>   `not_wired`** (cero efecto): los consume el **playground observado** (ADR-019 D2,
>   invariante de no-efecto). **Intacto**.
> - `build_chat_tool_registry(session, user_id, tools_enabled)`
>   (`app/llm/tools/agent_registry.py`) es el del **chat de producción** (ADR-022): trae
>   los `calendar.*` / `task.*` / `reminder.*` **reales** de los namespaces que el modo
>   habilita en `tools_enabled` (vía `_AGENT_TOOL_BUILDERS`). Lo arma `build_memory_context`
>   (`_default_reg`). Gateado estrictamente por modo: para los modos del alias
>   `conversacional` (`tools_enabled=[]`) queda vacío.
> - `calendar_registry(store)` / `task_registry(store)` / `reminder_registry(store)` /
>   `_build_agent_registry(...)` son los tools **reales** que usa la **pasada async del
>   agente** (`app/workflows/agent_pass.py`), hoy **dormant** (ADR-022 D5): registrada pero
>   sin encolador, reservada para una futura pasada en los modos del alias
>   `conversacional`.
>
> En las tres superficies el `user_id` nunca viaja como argumento (el store ya lo tiene;
> `extra='forbid'` lo impide), igual que la memoria.
>
> **Huso.** Los registries reales reciben el huso IANA del usuario (`tz`; en el chat,
> `users.time_zone`, el mismo del preámbulo de fecha/hora; en la pasada async, el de la
> app). Una fecha de los args sin offset (`2026-12-09T10:00:00`) se toma como hora local de
> ese huso (`IsoDatetime` + `tz_context`); una con offset no se toca. Sin esto, el driver
> de Postgres la guardaba en el huso del servidor.
>
> Las clases reales son `AgentCreateEventTool` / `AgentListEventsTool` /
> `AgentUpdateEventTool` / `AgentDeleteEventTool` / `AgentCreateTaskTool` /
> `AgentListTasksTool` / `AgentCompleteTaskTool` / `AgentSetReminderTool` /
> `AgentListRemindersTool` / `AgentUpdateReminderTool` / `AgentCancelReminderTool`
> (stateful); los stubs `CreateEventTool` / `ListEventsTool` / `CreateTaskTool` /
> `ListTasksTool` / `SetReminderTool` / `ListRemindersTool` se conservan para el
> playground. Las que editan, borran o completan no tienen stub: el playground no las ve.

### Altas que ya existen

`calendar.create_event`, `reminder.set` y `task.create_task` buscan, antes de crear, algo
parecido que la persona ya tenga («pasame la clase de inglés a las 19» llegaba como un alta y
quedaba repetida). Las tres responden igual (`app/llm/tools/duplicates.py`):

- **La misma cosa a la misma hora** (el título idéntico, salvo tildes, mayúsculas y espacios):
  devuelve la fila que ya estaba, con `created: false` y `note`. Una fecha de una serie cuenta
  como esa hora. Si la creó este mismo turno, la `note` lo dice.
- **Parecida**: no crea nada y devuelve
  `{ "status": "confirmation_required", "action", "created": false, "events" | "reminders" | "tasks": [...], "detail" }`:
  las parecidas con su `id` y qué se puede hacer (cambiar una, con qué tool, o crear otra).
  Qué corresponde lo decide el modelo, según lo que le pidieron.
- **Crear otra igual**: repetir la llamada, después de haber visto el freno. Ese título queda
  habilitado por el resto del turno. Dos llamadas iguales en la misma tanda se frenan las dos:
  el modelo todavía no vio la respuesta. No hay un argumento para saltearlo: con uno en la
  definición, el modelo dejaba de preguntar «¿cuál?» en otros pedidos.
- **Qué título es parecido**: el idéntico, o las palabras con contenido de uno (sin tildes,
  mayúsculas, artículos ni preposiciones) enteras adentro del otro («Dentista» y «Dentista con
  Pérez»). «sin», los números, «C++» y la letra de «vitamina A» o «grupo E» son contenido. Las
  genéricas («turno», «clase», «reunión») solas no alcanzan, y si se contradicen separan (una
  llamada con Martín no es la reunión con Martín).
- **Qué no cuenta**: lo creado en ese mismo turno («tomar agua a las 12 y a las 16» son dos),
  un evento cancelado, un recordatorio enviado, hecho, cancelado o vencido, y una tarea hecha.
- **Eventos**: se miran los de hoy (también los que ya terminaron) y los 30 días siguientes, o
  hasta 30 días después del que se crea, si es más lejos. Uno de Google también frena; el
  `detail` aclara que desde Ynara no se puede cambiar. Si el pedido trae `recurrence` y el que
  hay es suelto, aclara que no se convierte en serie: se crea la serie y se borra el suelto.
- **Tareas**: ninguna tool les cambia la fecha. El `detail` dice cómo: crear la nueva, con la
  misma duración, y borrar la anterior. La prioridad no se copia: la tool no la acepta.
- **Pedidos simultáneos**: es una lectura seguida de una escritura, sin bloqueo. Dos turnos de
  la misma persona a la vez (dos dispositivos) pueden crear los dos.

### Elegir entre parecidos

`calendar.update_event`, `calendar.delete_event`, `reminder.update` y `reminder.cancel` no tocan
nada en la primera llamada si hay otro próximo o pendiente con un título parecido: devuelven
`confirmation_required` con el elegido y los otros en `events` o `reminders` (con su hora y su
repetición). Si la persona dejó claro cuál, el modelo repite la misma llamada; si no, pregunta.
No frenan lo que creó ese turno ni las fechas de una misma serie, y con el `id` de la serie
entera no vuelven a preguntar.

Ningún freno gasta el tope de 8 llamadas por turno, pero hay un tope duro de 16 con ellos
incluidos (`MAX_TOOL_RUNS_PER_TURN`).

### Quién escribe la confirmación

Si el pedido es una sola acción simple, el chat la confirma con una frase armada por el
backend con lo que quedó guardado, sin otra llamada al modelo
(`app/llm/confirmations.py`): «Listo, agendé «Reunión con Ana» para mañana de 15:00 a
16:00.» Lo hace solo si entiende cada palabra del pedido: si sobra una, escribe el modelo.
También si hay una pregunta, algo que se repite, algo de salud o de un momento difícil, un
mensaje marcado como delicado, una hora que la persona no dijo, más de una acción, un freno o
un error, y en las tools de memoria.

### calendar.create_event

- **Descripción**: agendar un evento en el calendario del usuario.
- **Parámetros (tool real, espejan `EventCreate`)**:
  - `title: str` (no vacío)
  - `start_at: datetime` (ISO 8601 con timezone; rechaza epoch numérico)
  - `duration_min: int | None` (entero positivo, como mucho 43200, un mes; el fin del
    bloque es derivado; si no viene o viene `null`, 60, o 1440 con `all_day`, así el
    modelo no frena el turno para preguntarla)
  - `mode: str | None` (uno de los modos; opcional)
  - `all_day: bool` (día completo; default `false`)
  - `location: str | None`
  - `time_zone: str | None`
  - `recurrence: list[str] | None` (RRULE; si no vacía, exige `time_zone` — ADR-023)
- **Parecidos**: ver [Altas que ya existen](#altas-que-ya-existen)
- **Habilitada en modos**: productividad (los modos con `calendar` en `tools_enabled`).
- **Ejemplo**:
  ```json
  {
    "tool": "calendar.create_event",
    "args": {
      "title": "Tomar café con Carla",
      "start_at": "2026-05-20T15:00:00-03:00",
      "duration_min": 60
    }
  }
  ```
- **Efecto (tool real)**: INSERTA en `calendar_events` (status `confirmed`), atado al
  `user_id` del store. Desde ADR-022 corre **síncrona en el chat** (productividad): la
  escritura commitea atómica con el turno. **Idempotente**: deduplica por la tupla
  natural `(user_id, title, start_at, duration_min, recurrence, location, all_day)`, sin contar los cancelados → un reintento (loop o futura
  pasada async) NO agenda el evento dos veces. Devuelve el evento serializado (`id` +
  campos del wire, sin `user_id`/timestamps), y `created`: `true` solo si esta llamada insertó la fila (con `false` ya existía y no es de este turno, así que un «deshacer» del cliente no la borra).
- **Errores**: `invalid_arguments` (args malformados: título vacío, `duration_min` no
  positivo, fecha no-ISO/epoch, `user_id` u otro extra, `recurrence` sin `time_zone`).
- **Stub (playground observado)**: la versión del `default_registry()` valida args y
  devuelve `not_wired` (cero efecto). Sus params son `start`/`end`/`attendees` (shape
  histórico M6, observación pura).

### calendar.list_events

- **Descripción**: listar eventos en una ventana de tiempo.
- **Parámetros**:
  - `from_dt: datetime` (ISO 8601)
  - `to_dt: datetime`
- **Habilitada en modos**: productividad.
- **Efecto (tool real)**: lee los `calendar_events` del usuario que arrancan en
  `[from_dt, to_dt)` o que ya estaban en curso (un viaje de varios días, con su `start_at`
  real, anterior a la ventana; uno de día completo termina a la medianoche de su huso, aunque
  se haya guardado con hora), ordenados por `start_at` ASC. Devuelve `{ "events": [...] }`
  (eventos serializados, sin metadata interna). Un evento que se repite va en una sola fila si
  alguna de sus fechas cae en la ventana, aunque haya empezado antes: `start_at` es la primera
  de esas fechas, `dates` las trae si son más de una (hasta 14) y `more_dates` avisa si hay
  más; si ninguna arranca ahí, va la que estaba en curso. `note` aparece si no se revisó todo
  (más de 50 filas, y entonces quedan afuera primero los que estaban en curso; más de 50 series
  sin terminar; series con demasiadas fechas salteadas o con una regla que Ynara no sabe
  evaluar; o una ventana de más de 366 días) y si después de la ventana hay eventos que no
  salieron; con las dos cosas, en ese orden. El stub del `default_registry()` sigue
  devolviendo `not_wired`.

### calendar.update_event

- **Descripción**: mover o editar un evento. Se manda solo lo que cambia.
- **Parámetros**:
  - `event_id: UUID` (el `id` que devolvió `calendar.list_events`)
  - al menos uno de `title` (1–200), `start_at` (ISO 8601), `duration_min` (1–43200),
    `location` (≤ 500), `time_zone` (IANA). Ausente o `null` = queda como estaba.
- **Habilitada en modos**: productividad.
- **Huso**: un `start_at` sin offset toma el huso del evento (el `time_zone` que llega,
  si no el guardado) y, si el evento no tiene, el del usuario: la misma regla que
  `calendar.create_event`.
- **Efecto**: `CalendarEventStore.update_event` (el mismo del `PATCH /v1/events/{id}`). Un evento importado de Google Calendar (`source = "google"`, ADR-041) es de solo lectura: devuelve `event_read_only` con un mensaje en rioplatense para la persona y no cambia nada.
  Devuelve el evento serializado y `changed` (`false` si ya estaba así).
- **Evento que se repite**: se cambia entero, nunca una fecha sola. Con el `id` del evento
  devuelve `confirmation_required`, sin cambiar nada, y en `target.id` el id de la serie
  entera: con ese sí se cambia. La hora nueva se aplica a toda la serie
  y se conserva el día en que empezó; la respuesta trae en `start_at` la fecha pedida.
- **Errores**: `invalid_arguments` (id que no es UUID, nada que cambiar, valores fuera
  de cota, huso no IANA, recurrencia que quedaría sin `time_zone`); `series_not_movable`
  (cambiar el día o el huso de una serie, o una hora con la que cambiarían sus fechas);
  `not_found` (el
  evento no existe o es de otro usuario — mismo error, sin oráculo).

### calendar.delete_event

- **Descripción**: borrar un evento, solo cuando el usuario lo pide.
- **Parámetros**: `event_id: UUID` (de `calendar.list_events`), `confirmed: bool = False`.
- **Habilitada en modos**: productividad.
- **Confirmación**: sin `confirmed=true` no borra y devuelve
  `{ "status": "confirmation_required", "action", "target": <la fila>, "detail" }`, el
  mismo patrón que `memory.delete`. El modelo manda `confirmed=true` solo si el usuario
  ya confirmó o nombró exactamente esa fila en su mensaje. Un evento que se repite se borra
  con todas sus fechas y exige además el id de la serie, que llega en `target.id`.
- **Efecto**: `CalendarEventStore.delete_event` (el del `DELETE /v1/events/{id}`). Un evento importado de Google Calendar es de solo lectura: devuelve `event_read_only` (antes de pedir confirmación) y no borra nada.
  Devuelve `{ "deleted": <evento serializado> }`, lo borrado, para que el chat lo cuente
  (no el `{ "deleted": true, "id" }` de `memory.delete`).
- **Errores**: `invalid_arguments` (id que no es UUID); `not_found` (inexistente o ajeno).

### task.create_task

- **Descripción**: crear una tarea o pendiente del usuario (la prioridad del día).
- **Parámetros (tool real, espejan `TaskCreate`)**:
  - `title: str` (no vacío, máx 200 — cota LLM-fed)
  - `scheduled_at: datetime | None` (ISO 8601 con timezone; rechaza epoch numérico; opcional).
    Si el usuario dice un día, va acá y no en el título; con el día sin hora, a las
    09:00 de ese día, o a la próxima hora en punto si es hoy y ya pasaron las 09:00
  - `duration_min: int | None` (entero positivo, máx 43200 — cota LLM-fed; opcional).
    Solo si el usuario dice cuánto lleva
- **Parecidos**: ver [Altas que ya existen](#altas-que-ya-existen)
- **Habilitada en modos**: productividad (los modos con `task` en `tools_enabled`).
- **Ejemplo**:
  ```json
  {
    "tool": "task.create_task",
    "args": {
      "title": "Comprar pan",
      "scheduled_at": "2026-05-20T18:00:00-03:00",
      "duration_min": 15
    }
  }
  ```
- **Efecto (tool real)**: INSERTA en `tasks` (status `pending`), atado al `user_id` del
  store. Desde ADR-022 corre **síncrona en el chat** (productividad): la escritura
  commitea atómica con el turno. **Idempotente**: deduplica por la tupla natural
  `(user_id, title, scheduled_at, duration_min)` (con `IS NULL` si falta alguno), entre las pendientes → un
  reintento (loop o futura pasada async) NO crea el to-do dos veces. Devuelve la tarea
  serializada (`id` + campos del wire, sin `user_id`/timestamps), y `created`: `true` solo si esta llamada insertó la fila (con `false` ya existía y no es de este turno, así que un «deshacer» del cliente no la borra).
- **Errores**: `invalid_arguments` (args malformados: título vacío o > 200,
  `duration_min` no positivo o > 43200, fecha no-ISO/epoch, `user_id` u otro extra).
- **Stub (playground observado)**: la versión del `default_registry()` valida args y
  devuelve `not_wired` (cero efecto). Sus params son `title`/`due` (shape de observación
  pura).

### task.list_tasks

- **Descripción**: listar las tareas/pendientes del usuario.
- **Parámetros**: ninguno (lista todas).
- **Habilitada en modos**: productividad.
- **Efecto (tool real)**: lee `tasks` del usuario (pending primero, luego por
  `scheduled_at` ASC). Devuelve `{ "tasks": [...] }` (tareas serializadas, sin metadata
  interna). El stub del `default_registry()` sigue devolviendo `not_wired`.

### task.complete_task

- **Descripción**: tachar una tarea (`status: "done"`) o reabrirla (`"pending"`).
- **Parámetros**: `task_id: UUID` (de `task.list_tasks`), `status: "done" | "pending"`,
  obligatorio. No es un toggle: el modelo dice cómo tiene que quedar.
- **Habilitada en modos**: productividad.
- **Efecto**: `TaskStore.set_status` (el del `PATCH /v1/tasks/{id}`). Devuelve la tarea
  serializada y `changed` (`false` si ya estaba en ese estado).
- **Errores**: `invalid_arguments` (id que no es UUID, `status` ausente o desconocido);
  `not_found` (inexistente o ajena).

### task.delete_task

- **Descripción**: borrar una tarea, solo cuando el usuario lo pide (para tacharla está
  `task.complete_task`).
- **Parámetros**: `task_id: UUID` (de `task.list_tasks`), `confirmed: bool = False`.
- **Habilitada en modos**: productividad.
- **Confirmación**: sin `confirmed=true` no borra y devuelve
  `{ "status": "confirmation_required", "action", "target": <la fila>, "detail" }`, el
  mismo patrón que `calendar.delete_event` y `memory.delete`. El modelo manda
  `confirmed=true` solo si el usuario ya confirmó o nombró exactamente esa tarea.
- **Efecto**: `TaskStore.delete_task` (el del `DELETE /v1/tasks/{id}`). Devuelve
  `{ "deleted": <tarea serializada> }`; el registro de acciones del turno lo guarda con el
  efecto `deleted`.
- **Errores**: `invalid_arguments` (id que no es UUID, `user_id` u otro extra);
  `not_found` (inexistente o ajena).

### reminder.set

- **Descripción**: crear un recordatorio para una fecha y hora.
- **Parámetros (tool real)**:
  - `text: str` (no vacío, máx 200 — cota LLM-fed)
  - `when: datetime` (ISO 8601 con tz; rechaza epoch numérico) → mapea a `remind_at`
  - `recurrence: str | None` (una `RRULE` diaria, semanal, mensual o anual, sin `COUNT`;
    ADR-042 D4b). Con ella, `when` da la hora y puede ya haber pasado: arranca en la primera
    fecha futura de la regla
- **Parecidos**: ver [Altas que ya existen](#altas-que-ya-existen)
- **Habilitada en modos**: productividad (los modos con `reminder` en `tools_enabled`).
- **Ejemplo**:
  ```json
  {
    "tool": "reminder.set",
    "args": {
      "text": "Llamar al dentista",
      "when": "2026-05-20T15:00:00-03:00"
    }
  }
  ```
- **Efecto (tool real)**: INSERTA en `reminders` (status `pending`), atado al `user_id` del
  store. Desde ADR-022 corre **síncrona en el chat** (productividad): commitea atómica con
  el turno. **Idempotente**: deduplica por la tupla natural `(user_id, text, remind_at, recurrence)`, entre los pendientes →
  un reintento NO crea el aviso dos veces. El scheduler `dispatch_due_reminders` (beat 1 min)
  despacha los vencidos, les manda el aviso por Web Push (ADR-042) y los pasa a `sent`. La
  descripción le dice al modelo que el aviso llega solo con los avisos prendidos en «Vos»
  en ese dispositivo y que no lo prometa. Devuelve
  el recordatorio serializado (`id` + campos del wire, sin `user_id`/timestamps), y `created`: `true` solo si esta llamada insertó la fila (con `false` ya existía y no es de este turno, así que un «deshacer» del cliente no la borra).
- **Errores**: `invalid_arguments` (texto vacío o > 200, `when` no-ISO/epoch, `when` que no
  es futuro y no se repite —igual que `reminder.update`—, `recurrence` inválida o sin ninguna
  fecha futura, `user_id` u otro extra).
- **Stub (playground observado)**: la versión del `default_registry()` valida args y
  devuelve `not_wired` (cero efecto).

### reminder.list

- **Descripción**: listar los recordatorios del usuario en una ventana de tiempo.
- **Parámetros (tool real)**:
  - `from_dt: datetime` (ISO 8601)
  - `to_dt: datetime` (ISO 8601; debe ser `from_dt < to_dt`)
- **Habilitada en modos**: productividad.
- **Efecto (tool real)**: lee `reminders` del usuario que vencen en `[from_dt, to_dt)`,
  ordenados por `remind_at` ASC (cap `AGENT_LIST_RESULT_LIMIT`). Devuelve
  `{ "reminders": [...] }` (serializados, sin metadata interna). Uno que se repite sale una
  vez, con su primera fecha dentro de la ventana. Sin ventana no salen los días ya pasados
  de una serie. El stub del
  `default_registry()` sigue devolviendo `not_wired`.
- **Errores**: `invalid_arguments` (args malformados; `from_dt >= to_dt`).

### reminder.update

- **Descripción**: cambiar la hora, el texto o la repetición de un recordatorio.
- **Parámetros**: `reminder_id: UUID` (de `reminder.list`) y al menos uno de `text`
  (1–200), `when` (ISO 8601; sin offset, hora local del usuario; tiene que ser futura, salvo
  que se repita), `recurrence` (como en `reminder.set`) y `stop_repeating: bool` (deja de
  repetirse después de la próxima vez; no va junto con `recurrence`).
- **Habilitada en modos**: productividad.
- **Efecto**: `ReminderStore.update_reminder` (el del `PATCH /v1/reminders/{id}`). Solo
  escribe lo que cambia de verdad. Si `when` mueve la hora, el aviso vuelve a `pending`
  y uno ya enviado o cancelado se dispara a la hora nueva; la misma hora no lo re-arma
  (el `PATCH` REST hace lo mismo con un `sent` movido a una hora futura). Devuelve el recordatorio
  serializado y `changed` (`false` si nada cambió).
- **Errores**: `invalid_arguments` (id que no es UUID, nada que cambiar, texto vacío,
  `when` no-ISO/epoch, pasado o ahora); `not_found` (inexistente o ajeno).

### reminder.cancel

- **Descripción**: cancelar un recordatorio, solo cuando el usuario lo pide. Lo borra; si se
  repite, con todas sus fechas.
- **Parámetros**: `reminder_id: UUID` (de `reminder.list`), `confirmed: bool = False`.
- **Habilitada en modos**: productividad.
- **Confirmación**: sin `confirmed=true` no borra y devuelve
  `{ "status": "confirmation_required", "action", "target": <la fila>, "detail" }`, el
  mismo patrón que `memory.delete`. El modelo manda `confirmed=true` solo si el usuario
  ya confirmó o nombró exactamente esa fila en su mensaje.
- **Efecto**: `ReminderStore.delete_reminder` (el del `DELETE /v1/reminders/{id}`).
  Devuelve `{ "deleted": <recordatorio serializado> }`.
- **Errores**: `invalid_arguments` (id que no es UUID); `not_found` (inexistente o ajeno).

### memory.add

- **Descripción**: registrar un hecho nuevo en la memoria semántica del usuario. **No escribe de forma síncrona**: la consolidación es async (M8); el efecto es diferido. Devuelve confirmación inmediata con el detalle pendiente.
- **Parámetros**:
  - `content: str`
  - `layer: Literal["semantic"]` (hoy solo semántica; episódica/procedural van por el pipeline async de M8)
  - `importance: int | None` (0-100)
- **Habilitada en modos**: productividad, memoria. Se habilita vía el router (M8), no por `default_registry()`.
- **Memoria en pausa** (`preferences.memory_paused`, B9): devuelve
  `{ "error": { "code": "memory_paused", "message": ... } }` sin acusar recibo. Con la
  pausa prendida no se guarda nada nuevo de las charlas: ni la consolidación del turno ni
  el resumen episódico al cerrar la sesión. El modelo le dice a la persona que no lo guardó
  y que la reactiva desde Vos. En pausa, `memory.search` y `memory.delete` siguen andando
  (leer no escribe; olvidar siempre se puede). Borde conocido: si la persona pausa, charla,
  reactiva la memoria y recién después se cierra la sesión, esa charla sí se resume (la
  pausa se mira al cerrar, no turno por turno). `POST /v1/onboarding` tampoco siembra nada
  en pausa, y lo dice en la respuesta.

### memory.search

- **Parámetros**:
  - `query: str`
  - `limit: int = 5` (rango `[1, 20]`)
- **Búsqueda semantic-only**: no hay parámetro de capa; envuelve `SemanticMemoryStore` (solo memoria semántica).
- **Resultado**: `{ "results": [ { "id", "content", "importance" } ] }` — cada hit se proyecta
  con `_project_memory_result` (`memory.py`): solo `id` / `content` / `importance` (+ `score`
  si el reranker lo anota, forward-compat). **NUNCA** expone `user_id`, `source_session_id`,
  `created_at` ni `updated_at` (anti-PII / no regurgitar metadata interna, regla #4).
- **Habilitada en modos**: productividad, memoria.
- **Errores**: `invalid_arguments` (args malformados).

### memory.update

- **Parámetros**: `id: str`, `content: str`, `confirmed: bool = False`.
- **Resultado**: si `confirmed` es `false` u omitido, no modifica el store y devuelve
  `{ "status": "confirmation_required", "action": "memory.update", "id": "<id>", "detail": "..." }`.
  Con `confirmed=true`, devuelve el mismo shape proyectado que `memory.search` — `{ "id", "content",
  "importance" }` (+ `score` si existe). Re-embeddea + re-cifra el hecho; nunca devuelve
  `user_id` / `source_session_id` / timestamps (regla #4).
- **Habilitada en modos**: productividad, memoria.
- **Errores**: `invalid_arguments` (args malformados o `id` que no es UUID); `not_found`
  (el `id` no existe o pertenece a otro usuario — mismo error, sin oráculo);
  `memory_paused` (memoria en pausa, B9: no toca el store). `memory.search` y
  `memory.delete` siguen andando en pausa (leer y olvidar siempre se puede).

### memory.delete

- **Parámetros**: `id: str`, `confirmed: bool = False`.
- **Resultado**: si `confirmed` es `false` u omitido, no modifica el store y devuelve
  `{ "status": "confirmation_required", "action": "memory.delete", "id": "<id>", "detail": "..." }`.
  Con `confirmed=true`, devuelve `{ "deleted": true, "id": "<id>" }`. Hard-delete físico;
  el blob cifrado nunca viaja.
- **Habilitada en modos**: productividad, memoria.
- **Errores**: `invalid_arguments` (args malformados o `id` que no es UUID); `not_found`
  (el `id` no existe o pertenece a otro usuario — mismo error, sin oráculo).

### mode.switch

> **Estado: planeada — NO implementada todavía** (el cambio de modo hoy lo
> maneja el router, no una tool del LLM: `request.mode` entra como `Mode` en el
> request a `app/llm/router.py`; no existe `app/llm/tools/mode.py` ni se registra
> en `default_registry()`). El diseño de abajo queda como referencia para cuando
> se implemente como tool.

- **Descripción**: cambiar de modo (manual o sugerido por el agente).
- **Parámetros**: `target_mode: Literal["productividad", "estudio", "bienestar", "vida", "memoria"]`.
- **Habilitada en modos**: todos (sería la única tool global).

## Agregar una tool nueva

Playbook detallado: `.claude/skills/add-llm-tool/SKILL.md`. En resumen, una
tool de agente **con efecto real en el chat de producción**:

1. Schema Pydantic de args en `app/llm/tools/<namespace>.py` (fechas con `IsoDatetime`,
   validadas con `model_validate(arguments, context=tz_context(self._tz))`).
2. Clase `Tool` con `execute` que devuelve el resultado o `tool_error(...)` — nunca `raise`.
3. Store de dominio + builder `<namespace>_registry(store, *, tz)`.
4. **Registrar el `namespace → builder` en `_AGENT_TOOL_BUILDERS`** de
   `app/llm/tools/agent_registry.py` (la vía de PRODUCCIÓN, ADR-022: la consume
   `build_chat_tool_registry`). **NO** `default_registry()` (son solo los stubs `not_wired`
   del playground observado, ADR-019, cero efecto en el chat).
5. Habilitar el namespace en `ynara.config.json[modes][*].tools_enabled`.
6. Documentarla acá.
7. Tests (unit del schema/tool + integración del store).
