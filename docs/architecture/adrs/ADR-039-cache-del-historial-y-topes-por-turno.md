# ADR-039: Caché del historial y topes por turno del tool loop

## Estado

Aceptado (2026-12-08, dueño del producto)

Enmienda [ADR-031](./ADR-031-cliente-nativo-messages-api.md) D6 (dónde va lo variable y
dónde van los cortes de caché) y D5 (el tope de llamadas pasa a ser por turno y un
resultado grande se recorta en vez de reemplazarse). El resto de ADR-031 no cambia.
(Los números 037 y 038 los usan otras ramas abiertas.)

## Fecha

2026-12-08

## Contexto

ADR-031 D6 partió el system en dos mensajes: el prompt del modo, con `cache_control`, y lo
que cambia por mensaje (la fecha y hora al minuto y el bloque de memoria). Con ese orden el
proveedor lee de la caché solo las tools y el prompt del modo. Todo lo que va después del
system cambia en cada mensaje, así que el historial nunca se lee de la caché: ni entre
turnos ni entre las llamadas de una misma vuelta con tools. D6 dejó la caché del historial
«para cuando las mediciones de costo lo pidan». La investigación del 2026-12-08 (Ynara
contra el asistente de Pegasuz) la puso primera en ahorro.

Con Claude Sonnet 5.5, la lectura de caché cuesta 0,05 veces la entrada ($0,10 por millón
de tokens contra $2) y la escritura de 5 minutos, 1,25 veces. El prefijo mínimo cacheable es
de 512 tokens, la API acepta hasta 4 cortes por request, y cada corte busca la entrada
anterior hasta 20 bloques hacia atrás.

El tool loop, además, tiene dos agujeros de costo y de calidad:

- `MAX_CALLS_PER_TURN` (8) se aplica por llamada al modelo, no por turno: con 5 vueltas, un
  turno puede ejecutar 40 tools.
- Un resultado de más de 32 KB se reemplaza entero por `tool_error("result_too_large")`: el
  modelo no ve ni un dato.

## Decisión

### D1 — Lo variable va en el mensaje actual, después del historial

El system es solo el prompt del modo. La fecha y hora y el bloque de memoria abren el
mensaje actual de la persona, dentro de `<turn_context>`, con una línea que dice que lo
agrega Ynara y no lo escribió la persona. Después va el texto de la persona.

- Funciona igual con los dos clientes: la Messages API y Chat Completions reciben un
  mensaje `user` común. No se usa un mensaje `system` a mitad de la conversación: no todos
  los modelos lo aceptan (Claude Sonnet 5 responde 400) ni todos los proveedores
  compatibles con OpenAI.
- El historial se sigue guardando como texto plano, sin el contexto del turno. Por eso el
  turno siguiente repite byte a byte todo lo anterior al mensaje actual.
- El bloque de memoria sigue en `<user_memory_data>`, que el prompt ya trata como datos.
  Una etiqueta `turn_context` escrita dentro de un recuerdo se neutraliza, y en el texto de
  la persona se neutralizan las `turn_context` y las `user_memory_data`: no puede armar un
  bloque que parezca de Ynara.
- La pasada del agente (`agent_pass`) no cambia de forma: sigue con dos mensajes `system`
  y marca el primero.

### D2 — Cortes de caché marcados por el llamador

`ChatMessage` suma `cache_breakpoint: bool`. Quiere decir que el prompt hasta ese mensaje
no cambia en el turno siguiente. El cliente de Anthropic pone `cache_control` (5 minutos)
en el último bloque de cada mensaje marcado. El cliente compatible con OpenAI lo ignora.
El router marca:

1. el prompt del modo (cubre también las tools, que se renderizan antes);
2. el último mensaje del historial.

El cliente agrega un tercer corte al final de cada llamada con tools y `tool_choice`
`auto` desde la segunda de la vuelta (la que llega con un resultado de tool al final). Así
la llamada siguiente lee todo lo anterior. La primera no lo escribe: un turno que responde
sin tools pagaría una escritura que nadie lee; la segunda llamada igual lee de la caché
hasta el corte del historial. La confirmación forzada (`none`) cierra la vuelta y no lo
escribe. Si un llamador marca de más, quedan las marcas
del system y las más recientes, hasta 4. Un bloque de razonamiento no lleva marca.

La regla anterior («con dos o más `system`, el primero se cachea») se va: ahora cachea solo
lo marcado.

### D3 — Tope de 8 llamadas a tools por turno

`MAX_TOOL_CALLS_PER_TURN` (8) cuenta las llamadas de todo el turno. Las que pasan el tope
reciben `tool_error("call_limit")`, como hoy (D5 de ADR-031). Cuando el tope se agota, el
loop pide una última respuesta con `tool_choice="none"` y la intención de razonamiento del
turno. Pasar de `auto` a `none` invalida la caché de los mensajes: esa llamada reusa solo
las tools y el system, y por eso manda las mismas tools. Si esa respuesta viene vacía, el
turno cierra con `finish_reason="tool_call_limit"` y nunca con el acuse «Listo, hecho.»:
si alguna tool salió bien, con «Hice lo que pude con esto; abajo está el detalle.», que
manda a las filas de acciones sin afirmar que todo salió bien; si ninguna, con el texto de
respaldo. `MAX_TOOL_ITERATIONS` sigue en 5.

Desde el 30/12/2026, un freno (`confirmation_required`: la tool no hizo nada) no gasta el tope:
cinco fechas de algo que ya existe son cinco frenos y cinco altas. Con los frenos incluidos hay
un tope duro de 16 (`MAX_TOOL_RUNS_PER_TURN`).

### D4 — Un resultado grande se recorta por estructura

Si el JSON de un resultado pasa de 32 KB, el loop recorta las listas del primer nivel,
de la más pesada en bytes a la más liviana. Recorta la primera que, sola, hace entrar el
resultado: deja los primeros elementos que entran y suma
`"truncated": {"<lista>": {"shown": N, "omitted": M}}`. Solo si ninguna alcanza sola vacía
la más pesada y vuelve a probar con las demás; una lista que entra entera no figura en
`truncated`. Si no hay listas o no alcanza ni vaciándolas, el resultado pasa a
`tool_error("result_too_large")`. Lo que guarda `actions` sigue siendo el resultado entero.

### D5 — Una respuesta cortada por `max_tokens` no suma texto

Si el turno termina en `finish_reason="length"`, el texto queda como vino y el
`finish_reason` llega tal cual al cliente. La web ya muestra «Respuesta cortada · Seguir»
con ese motivo. Un aviso del backend quedaría guardado en el historial y en la
consolidación como si lo hubiera dicho Ynara.

## Consecuencias positivas

- Desde el segundo mensaje de una sesión, el historial se lee de la caché. Dentro de la
  vuelta con tools, cada llamada lee la anterior.
- Un turno ejecuta como mucho 8 tools, y un turno que llega al tope igual contesta.
- Una lista grande llega al modelo con sus primeros elementos y la cuenta de lo omitido.

## Consecuencias negativas

- Cada mensaje escribe la caché de su historial (1,25 veces esos tokens). Si el turno
  siguiente llega después de 5 minutos, esa escritura se pierde. Medir el intervalo antes
  de pasar a 1 hora.
- El ahorro se pierde cuando el historial cambia de comienzo: el recorte por presupuesto
  (`trim_history_to_budget`) y la carga de los últimos 40 mensajes (`ChatService`) corren
  la ventana un mensaje por turno cuando la sesión es larga. Recortar en bloques es el paso
  siguiente.
- La fecha y la memoria pasan de las instrucciones del operador al mensaje de la persona.
  Por eso el bloque dice de dónde viene. Las evals miden si el modelo lo usa igual.
- La línea de D3 es un texto nuevo para la persona.

## Alternativas descartadas

- **Mensaje `system` a mitad de la conversación.** Es el canal del operador y resiste mejor
  una inyección. Pero da 400 en Claude Sonnet 5 y no es portable a los proveedores
  compatibles con OpenAI.
- **Caché automática de la API (`cache_control` en el request).** Pone un solo corte al
  final y no deja marcar el historial. Además, en los modos sin tools escribiría en cada
  mensaje un final que nadie lee.
- **TTL de 1 hora.** Cuesta el doble de escritura. Se decide con el intervalo medido entre
  mensajes.

## Relación con otros ADRs

- Enmienda [ADR-031](./ADR-031-cliente-nativo-messages-api.md) D5 y D6.
- Respeta [ADR-036](./ADR-036-streaming-real-del-chat.md): la respuesta final del tope
  sale por el mismo canal de tramos.

## Fuentes

- Caché de prompts: <https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md>
- Precios: <https://platform.claude.com/docs/en/about-claude/pricing>
