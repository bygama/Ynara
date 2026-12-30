# ADR-044: Cada modo puede tener su propio modelo, y la salud va siempre al modelo base

## Estado

Propuesto (2026-12-30). Enmienda [ADR-028](./ADR-028-inferencia-por-api.md) D3 (los alias de
modelo) y [ADR-035](./ADR-035-modo-automatico-por-pedido.md) D2 (el clasificador). Sin config
nueva no cambia nada: se mandan los mismos pedidos que antes.

## Fecha

2026-12-30

## Contexto

ADR-028 D3 dejó dos alias, `conversacional` y `agente`, y cada modo usa uno. Así, cambiar el
modelo o el razonamiento de un modo los cambia en todos los que comparten su alias, y también
en el clasificador y la consolidación, que van con `agente`.

Hay tareas que andan bien con un modelo más barato, como elegir el modo. Los mensajes sobre
salud o medicación son otra cosa: ahí un error es más grave, y no conviene que la calidad
dependa del modo en que cayó el mensaje.

## Decisión

### D1. Claves opcionales en `LLM_PROVIDERS`

`models` y `thinking` aceptan, además de los dos alias:

- los cinco modos: `productividad`, `estudio`, `bienestar`, `vida` y `memoria`;
- `clasificador`: la llamada que elige el modo en «Automático»;
- `consolidacion`: extraer recuerdos de un turno y resumir sesiones.

Los dos alias siguen siendo obligatorios y siguen definiendo el **rol** (tools, memoria, si se
pide razonar): lo dice `ynara.config.json`, que no cambia. Una clave desconocida corta el
arranque. En una entrada `anthropic`, cada clave de `models` lleva su `thinking`. El `off` de
`clasificador` no puede ser `adaptive`: contesta en 16 tokens y razonar se los gasta.

### D2. Una función elige, una vez por turno

`resolve_model` (`app/llm/model_routing.py`):

1. si el texto habla de salud, el alias base;
2. si no, la clave, si algún proveedor la sirve;
3. si no, el alias.

El clasificador se saltea el paso 1: usa siempre su clave. No contesta, solo elige el modo, y
en las pruebas Haiku acertó 176 de 176. Además, así su modelo no delata nada.

`route` la llama antes de recortar el historial y usa el mismo valor en todas las vueltas del
tool loop, porque los bloques de razonamiento se reenvían dentro del turno (ADR-031 D5).

| Uso | Clave | Texto que se mira |
|---|---|---|
| Chat, con o sin stream, y el chat hablado | la del modo | el mensaje y los últimos dos intercambios |
| Clasificador | `clasificador` | ninguno: siempre su clave |
| Consolidación de un turno | `consolidacion` | el turno y la respuesta anterior |
| Resumen de una sesión | `consolidacion` | la charla entera |
| `agent_pass` (hoy no se encola) | la del modo, porque usa las tools de ese modo | el turno |
| Playground del panel | ninguna: el alias que elige el operador | — |
| Evaluaciones | las mismas que lo que miden | lo mismo |

**La memoria guardada no se mira.** Ante «¿qué sabés de mí?» el mensaje no habla de salud, pero la
respuesta puede salir de recuerdos que sí. Si el modo tiene clave, contesta su modelo.

### D3. Qué es salud

`mentions_health` (`app/llm/health_topics.py`) es determinista y no llama a ningún modelo:
medicación (genéricos y marcas argentinas), dosis, síntomas, embarazo, enfermedades, estudios,
profesionales, sustancias y mascotas enfermas o intoxicadas. Tolera la falta de tildes, las
faltas de ortografía comunes y, en palabras de siete letras o más, un error de tipeo que no sea
en la primera letra. Un remedio que no está en la lista se reconoce por la terminación de su
droga («-azepam»).

Ante la duda, cuenta como salud: una falsa alarma cuesta centavos. «Turno con el dentista»
cuenta. Un cambio de tema justo después de un mensaje de salud también, porque se miran los
últimos dos intercambios. Los usos que no son de salud («dosis de paciencia», «la guardia del
edificio») se sacan antes. Las señales de crisis no cambian: corren antes de todo y no llegan al
modelo.

**Es una red parcial, no una garantía.** Se midió dos veces (2026-12-30) con frases escritas sin
ver el código:

| Muestra | Versión del detector | De salud reconocidas | Falsas alarmas |
|---|---|---|---|
| 1, 240 frases | la primera | 97 de 120 | 20 en 115 |
| 2, 200 frases más difíciles | la actual, ya ampliada | 65 de 110 | 15 en 90 |

Las otras 5 frases de la primera son cambios de tema justo después de hablar de salud: no están en
ninguna de las dos columnas, porque cuentan como salud a propósito. Entre las dos mediciones se
amplió el vocabulario por familias y después se ajustó mirando los fallos de la primera; por eso lo
que da hoy sobre ella no sirve como medida. La segunda no se usó para ajustar. Se escapan síntomas
contados sin nombrarlos («me levanté y se me movía todo el piso»), y eso no entra en una lista: no
se suma más vocabulario.

### D4. Respaldo

Si un proveedor declara una clave, los que no la declaran la sirven con el modelo y el
razonamiento de su alias base (`_with_optional_keys` en la factory). Así ninguno sale de la
cadena, y el orden de prioridad es el de siempre.

### D5. Límite de salida

La clave de un modo admite un `max_tokens_floor` de hasta 4096, y el recorte del historial
reserva eso mismo. El alias `conversacional` sigue en 2048: con razonamiento alto, ese tope
cortaba la respuesta. Un turno de salud usa la reserva de su alias.

### D6. No se registra que hubo salud

La elección no se loguea. Pero con un modelo propio, el modelo que respondió ya la delata. Por
eso:

- **`turn_trace`:** si el modo tiene clave, `models`, `cost_micros`, la caché y el recorte del
  historial van en `null` en **todos** los turnos de ese modo, sean o no de salud. En los
  modos sin clave no cambia nada, aunque `clasificador` esté declarada: su modelo es el mismo
  con cualquier mensaje.
- **`audit_log.origin_model_id`:** con `consolidacion` declarada, guarda el nombre de la clave en
  todas las filas, no el id del modelo.

- **Un stream cortado sin `usage`:** se anota con el alias base del modo, haya sido de salud o no.
  La clave pedida lo delataría.

**Lo que queda:** `llm_usage_daily` suma los tokens por persona, día y modelo real, porque de
ahí salen el costo y los topes, y la página de gasto del panel usa esas filas: `GET /v1/admin/usage`
devuelve el modelo por usuario y día. No guarda modo ni sesión, pero un día con uso del modelo base
en alguien que solo usa modos con modelo propio es un indicio. También lo son, en la traza de un
modo con clave, la latencia y la cantidad de tokens. Quien pueda ver el panel, esa tabla o los logs
tiene que saberlo.

### D7. Un circuit breaker por modelo propio

El modelo de una clave opcional tiene su propio breaker en cada proveedor: si se cae Haiku, no corta
a Sonnet. Los alias base comparten el del proveedor, como antes, y también una clave que usa el
mismo modelo que un alias base.

## Configuración recomendada

| Clave | Modelo | Por qué |
|---|---|---|
| `conversacional` y `agente` (los cinco modos y la consolidación) | Sonnet | es la base |
| `clasificador` | Haiku | acertó 176 de 176 y no contesta |

**Ningún modo lleva clave propia.** El detector deja pasar demasiado para darle a alguno un modelo
más débil. Además:

- **Estudio y Productividad:** en las pruebas, Haiku perdió 11 a 1 contra Sonnet en Estudio y
  duplicó eventos en Productividad.
- **Bienestar y Vida:** ahí cae casi todo lo de salud.
- **Memoria:** contesta con recuerdos guardados, que el detector no mira (D2).

La credencial va aparte, en `LLM_API_KEY_CLAUDE`.

```json
[
  {
    "name": "claude",
    "protocol": "anthropic",
    "base_url": "https://api.anthropic.com/v1",
    "models": {
      "conversacional": "claude-sonnet-5-5",
      "agente": "claude-sonnet-5-5",
      "clasificador": "claude-haiku-5-5"
    },
    "thinking": {
      "conversacional": {
        "on": {"type": "adaptive", "effort": "low"},
        "off": {"type": "adaptive", "effort": "low"},
        "max_tokens_floor": 2048
      },
      "agente": {
        "on": {"type": "adaptive", "effort": "medium"},
        "off": {"type": "between_tools", "effort": "medium"},
        "max_tokens_floor": 4096
      },
      "clasificador": {
        "on": {"type": "disabled", "effort": "low"},
        "off": {"type": "disabled", "effort": "low"}
      }
    }
  }
]
```

- Los valores de `conversacional` y `agente` son de ejemplo: al agregar claves hay que dejar los
  que ya están en uso.
- **Cómo se apaga el razonamiento depende del modelo.** Según la documentación de Anthropic, Haiku
  5.5 acepta `disabled` hasta `high` y rechaza `between_tools`; Sonnet 5.5, al revés.
- Si un modo conversacional lleva clave, el razonamiento que se usa es el de `off`: esos modos
  piden no razonar (ADR-031 D3).

Antes de usarlo en producción, probar el modelo nuevo con
`scripts/check_anthropic.py --modelo <id> --apagado disabled --enviar` (gasta).

## Qué haría falta para bajar un modo

1. Que el propio clasificador marque si el mensaje es de salud. En «Automático» ya lee cada
   mensaje, así que no suma una llamada. Con el modo elegido a mano no corre: ahí haría falta
   llamarlo igual o seguir en el modelo base.
2. Medir esa marca con frases nuevas escritas a ciegas, y acordar antes cuántas se pueden escapar.
3. Resolver la salud que viene de la memoria guardada.
4. Que el modelo más barato rinda igual en las pruebas de ese modo.

## Cómo volver atrás

Sacar las claves opcionales de `models` y `thinking` y redesplegar `api`, `worker` y `beat`. No
hay migración ni datos que tocar. Se puede sacar una sola: ese modo vuelve a su alias. Las filas
de `audit_log` escritas mientras tanto conservan `consolidacion` como modelo.

Una versión del backend anterior a este ADR también arranca con las claves puestas, y las
ignora.

## Consecuencias

### Positivas

- El modelo de un modo se cambia por entorno, sin tocar código ni a los demás modos.
- Los mensajes que el detector reconoce como de salud tienen un modelo fijo.
- Si se cae el modelo de una clave, los demás del proveedor siguen.
- El costo y los topes salen del modelo que respondió, como hasta ahora.

### Negativas

- La traza pierde el modelo y el costo por turno en los modos con clave propia; queda el
  acumulado diario.
- **El detector no alcanza para poner un modelo más débil en ningún modo.** En la segunda medición
  se le escaparon 45 de 110, y lo que no reconoce lo contesta el modelo del modo.
- Un mensaje de salud en medio de una charla cambia de modelo, y ese turno no aprovecha la caché
  del anterior.
- Si se cae el proveedor entero, cada modelo propio lo descubre por su cuenta: su breaker se abre
  después de sus propias fallas.

## Alternativas descartadas

- **Declarar el modelo en `ynara.config.json`:** ataría el modo a un modelo concreto, que es lo
  que ADR-028 D3 sacó.
- **Otra llamada a un modelo solo para decidir si es salud:** más costo y más espera en cada turno.
  Que lo marque el clasificador en la llamada que ya hace queda abierto (ver «Qué haría falta para
  bajar un modo»).
- **Loguear un motivo genérico cuando se usa el modelo base:** sería otra marca de salud.
- **Mandar también el clasificador al modelo base con un mensaje de salud:** no mejora la respuesta,
  y obligaba a ocultar el modelo y el costo en la traza de todos los modos.

## Implementación

- `app/core/constants.py` y `app/core/llm_providers.py`: las claves y su validación.
- `app/llm/model_routing.py`: la elección. `app/llm/health_topics.py` y
  `app/llm/health_vocabulary.py`: el detector y su vocabulario.
- `app/llm/clients/factory.py`: el respaldo. `app/llm/clients/resilient.py`: el breaker.
  `app/llm/context.py`: la reserva.
- `app/llm/router.py`, `mode_classifier.py`, `memory_engine.py`, `app/workflows/agent_pass.py` y
  `evals/`: los usos.
- `app/services/turn_trace.py`, `app/services/chat.py` y `app/llm/usage.py`: la traza y el uso.
- Tests: `tests/llm/test_model_routing.py` mira el pedido HTTP; `tests/llm/test_health_topics.py`
  es la tabla de frases.

## Links

- [ADR-028](./ADR-028-inferencia-por-api.md), [ADR-031](./ADR-031-cliente-nativo-messages-api.md)
  y [ADR-035](./ADR-035-modo-automatico-por-pedido.md)
- [Razonamiento por modelo](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration)
  en la documentación de Anthropic
