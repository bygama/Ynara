import { z } from "zod";

import { MemoryLayerSchema, ModeSchema } from "./modes";

/**
 * Contrato del chat — mirror del endpoint HTTP `/v1/chat(/stream)`.
 *
 * Fuente de verdad: `apps/backend/app/llm/schemas.py` (ChatRequest /
 * ChatResponse / ChatMessage), `apps/backend/app/schemas/session.py`
 * (SessionOut), `apps/backend/docs/ENDPOINTS.md` y las decisiones cerradas en
 * `docs/planning/RESPUESTAS-CONTRATO-CHAT.md` (PR #61).
 *
 * Regla "Pydantic gana, Zod sigue": si el backend cambia el contrato, se
 * corrige este mirror en el mismo PR. El Pydantic ya existe, así que la
 * divergencia es detectable en code review.
 */

/**
 * Límite de longitud del mensaje, en caracteres. Mismo valor que
 * `CHAT_TEXT_MAX_LENGTH` de `apps/backend/app/schemas/chat.py` (ADR-028 D9 no
 * lo cambia). No se ata a un modelo: el presupuesto de contexto es por alias
 * (`context_tokens` en `ynara.config.json[models]`) y 4000 caracteres entran
 * holgados en el alias más chico.
 */
export const CHAT_TEXT_MAX_LENGTH = 4000;

/**
 * `mode` del pedido que deja elegir el modo al backend (ADR-035). Mismo valor
 * que `AUTO_MODE` de `apps/backend/app/schemas/chat.py`.
 */
export const AUTO_MODE = "auto";

/** El `mode` de un pedido de chat: uno de los cinco modos o `"auto"`. */
export const ChatRequestModeSchema = z.union([ModeSchema, z.literal(AUTO_MODE)]);
export type ChatRequestMode = z.infer<typeof ChatRequestModeSchema>;

/**
 * Tope de `drop_last_turns`. Mismo valor que `DROP_LAST_TURNS_MAX` de
 * `apps/backend/app/schemas/chat.py`.
 */
export const DROP_LAST_TURNS_MAX = 50;

/**
 * Lo que pide un botón del chat para esta respuesta (#633): «Repetir» más corta
 * (`shorter`) o más detallada (`longer`) y «Seguir» después de detener
 * (`continue`). El texto que lee el modelo lo arma el backend; el cliente manda
 * solo esto. Pydantic: `ChatInstruction` de `apps/backend/app/schemas/chat.py`.
 */
export const ChatInstructionSchema = z.enum(["shorter", "longer", "continue"]);
export type ChatInstruction = z.infer<typeof ChatInstructionSchema>;

/**
 * Tope de `continue_after`. Mismo valor que `CONTINUE_AFTER_MAX_LENGTH` de
 * `apps/backend/app/schemas/chat.py`.
 */
export const CONTINUE_AFTER_MAX_LENGTH = 200;

/**
 * `code` del 409 de un pedido con `drop_last_turns > 0` cuya sesión ya terminó
 * (cerrada o inactiva): `{ detail: { code, message } }`. El backend no abre otra
 * sesión porque el turno reemplaza mensajes de esa conversación. Mismo valor que
 * `SESSION_ENDED_CODE` de `apps/backend/app/api/v1/_sessions.py`.
 */
export const CHAT_SESSION_ENDED_CODE = "session_ended";

/**
 * `code` del 409 de un pedido con `drop_last_turns > 0` que alcanza un intercambio
 * que no se puede reemplazar: `{ detail: { code, message } }`. El backend no llama al
 * modelo ni borra nada; el cliente lo manda como un mensaje nuevo. Mismo valor que
 * `TURN_NOT_REPLACEABLE_CODE` de `apps/backend/app/api/v1/_sessions.py`.
 */
export const CHAT_TURN_NOT_REPLACEABLE_CODE = "turn_not_replaceable";

/**
 * `code` del 404 de una sesión del chat ajena o inexistente:
 * `{ detail: { code, message } }`. Con él, el cliente distingue la sesión que falta de
 * cualquier otro 404 (un proxy durante un deploy) antes de olvidarla. Mismo valor que
 * `SESSION_NOT_FOUND_CODE` de `apps/backend/app/api/v1/_sessions.py`.
 */
export const CHAT_SESSION_NOT_FOUND_CODE = "session_not_found";

/**
 * Cabecera del 200 de `POST /v1/chat/stream` con el id de la sesión donde queda el
 * turno, el mismo `session_id` que traerá el `done` (#634). Con `"auto"` o en un chat
 * nuevo es lo único que dice dónde quedó un turno detenido antes del `done`. Mismo
 * valor que `CHAT_SESSION_HEADER` de `apps/backend/app/api/v1/_chat_stream.py`.
 */
export const CHAT_SESSION_HEADER = "X-Chat-Session-Id";

/**
 * Request a `POST /v1/chat` y `POST /v1/chat/stream`.
 *
 * `min(1)` y `max(CHAT_TEXT_MAX_LENGTH)` espejan el Pydantic
 * `ChatHttpRequest.text` (`apps/backend/app/schemas/chat.py`), que responde 422
 * fuera de rango. Validar client-side ahorra el viaje: no mandamos texto vacío
 * ni por encima del tope.
 */
export const ChatRequestSchema = z
  .object({
    text: z.string().min(1).max(CHAT_TEXT_MAX_LENGTH),
    // Pydantic: `Mode | Literal["auto"]`. Con `"auto"` el backend clasifica el
    // mensaje y la respuesta dice qué modo respondió (`mode`).
    mode: ChatRequestModeSchema,
    // Pydantic: `str | None = None`. Aceptamos ausente o null (= sesion nueva).
    session_id: z.string().uuid().nullable().optional(),
    // El id que el cliente le pone a la sesión de una charla nueva: si la red se corta antes
    // de saber cuál le tocó, el reintento con el mismo id sigue esa en vez de abrir otra. Va
    // sin `session_id`. Pydantic: `UUID | None = None` + validador.
    new_session_id: z.string().uuid().nullable().optional(),
    // Regenerar (1) o editar la k-ésima pregunta desde el final (k): el turno
    // reemplaza los últimos N intercambios de la sesión. Pydantic:
    // `int = Field(default=0, ge=0, le=DROP_LAST_TURNS_MAX)`.
    drop_last_turns: z.number().int().min(0).max(DROP_LAST_TURNS_MAX).optional(),
    // «Mandar de nuevo» una pregunta detenida antes de su respuesta (#634): el
    // backend reemplaza el último intercambio solo si su pregunta es `text`. No va
    // junto con `drop_last_turns > 0`. Pydantic: `bool = False` + validador.
    replace_stopped: z.boolean().optional(),
    // La instrucción de un botón, aparte de `text` (#633): el modelo la ve en el
    // turno actual y no se guarda como palabras de la persona. Pydantic:
    // `ChatInstruction | None = None`: null vale como ausente.
    instruction: ChatInstructionSchema.nullish(),
    // Las últimas palabras que la persona leyó de la respuesta detenida: solo, y
    // siempre, con `"continue"`. Pydantic: `str | None` con `strip_whitespace`,
    // `1..CONTINUE_AFTER_MAX_LENGTH`, + validador.
    continue_after: z.string().trim().min(1).max(CONTINUE_AFTER_MAX_LENGTH).nullish(),
  })
  .refine((req) => req.session_id == null || req.new_session_id == null, {
    message: "new_session_id va sin session_id",
    path: ["new_session_id"],
  })
  .refine((req) => !(req.replace_stopped && (req.drop_last_turns ?? 0) > 0), {
    message: "replace_stopped y drop_last_turns no van juntos",
    path: ["replace_stopped"],
  })
  .refine((req) => (req.instruction === "continue") === (req.continue_after != null), {
    message: 'continue_after va solo, y siempre, con instruction "continue"',
    path: ["continue_after"],
  })
  // «Repetir» un «Seguí» reemplaza ese intercambio (1) y sigue la respuesta de
  // antes; con 2 o más se descartaría la respuesta que dice seguir.
  .refine((req) => !(req.instruction === "continue" && (req.drop_last_turns ?? 0) > 1), {
    message: 'instruction "continue" va con drop_last_turns de 0 o 1',
    path: ["instruction"],
  });
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/**
 * Un mensaje del historial (formato OpenAI-like, mirror de `ChatMessage`).
 *
 * Pydantic define `content`/`tool_call_id`/`name` como `str | None = None`.
 * Pydantic v2 los serializa como `null` (no los omite), asi que el mirror usa
 * `.nullable().optional()`: acepta el campo ausente, presente con string, o
 * presente con `null` (p. ej. assistant que solo emite tool_calls).
 */
export const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string().nullable().optional(),
  tool_call_id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/**
 * Una acción ejecutada por el agente (tool call CON resultado).
 *
 * `result` es el dict que devuelve `ToolRegistry.execute` (hoy stub
 * `{ status: "not_wired" }`) o `{ error: { code, message } }` si falló.
 * Claves que el cliente lee, por tool (contrato en `apps/backend/docs/TOOLS.md`):
 * - `created` (boolean) en `calendar.create_event`, `task.create_task` y
 *   `reminder.set`: `true` solo si el turno insertó la fila; con `false` ya
 *   existía y un «deshacer» no la borra.
 * - `changed` (boolean) en `calendar.update_event`, `task.complete_task` y
 *   `reminder.update`: `false` si ya estaba así.
 * - `deleted`: en `calendar.delete_event`, `task.delete_task` y
 *   `reminder.cancel` es la fila borrada (objeto); en `memory.delete` es
 *   `true`, con el `id` aparte.
 * - `status: "confirmation_required"` en `calendar.delete_event`,
 *   `calendar.update_event`, `task.delete_task`, `reminder.update`,
 *   `reminder.cancel`, `memory.update` y `memory.delete`, y en las tres que
 *   crean si ya hay algo parecido (con `created: false`):
 *   no se hizo nada.
 *
 * Solo
 * los modos del alias `agente` (productividad, memoria) producen acciones; los
 * del alias `conversacional` → `[]`.
 */
export const ActionSchema = z.object({
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.unknown()),
  result: z.record(z.unknown()),
});
export type Action = z.infer<typeof ActionSchema>;

/** Response de `POST /v1/chat` (no-streaming). */
export const ChatResponseSchema = z.object({
  text: z.string(),
  // Siempre presente (vacío si no hubo acciones), nunca opcional —
  // matchea el default `actions = []` de Pydantic.
  actions: z.array(ActionSchema).default([]),
  session_id: z.string(),
  // `finish_reason` del router: required-pero-nullable, igual que `ended_at`.
  // El Pydantic `ChatHttpResponse.finish_reason: str | None = None` siempre
  // serializa la clave, con `null` cuando el router no lo seteó. A diferencia
  // de `StreamDoneSchema` (el `done` SSE lo coerciona a string no-null), el
  // no-streaming puede venir `null`.
  finish_reason: z.string().nullable(),
  // El modo que respondió (ADR-035). El Pydantic lo manda siempre; acá es
  // opcional para leer igual la respuesta de un backend anterior.
  mode: ModeSchema.optional(),
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

/**
 * Sesión de conversación (mirror COMPLETO de `SessionOut`).
 *
 * `ended_at` es required-pero-nullable en el Pydantic (`datetime | None`), no
 * opcional: la clave siempre viene, con `null` si la sesión sigue abierta.
 */
export const SessionSchema = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  mode: ModeSchema,
  started_at: z.string().datetime({ offset: true }),
  ended_at: z.string().datetime({ offset: true }).nullable(),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
});
export type Session = z.infer<typeof SessionSchema>;

// --- Eventos del stream SSE (`POST /v1/chat/stream`, ver `sse.ts`) ---

/** `event: token` — un fragmento de texto. El front concatena. */
export const StreamTokenSchema = z.object({
  delta: z.string(),
});
export type StreamToken = z.infer<typeof StreamTokenSchema>;

/**
 * `event: reasoning` — un fragmento del razonamiento del modelo. Con el
 * streaming real (#598) llega a medida que el modelo razona: antes del texto
 * de cada vuelta, así que puede intercalarse con `token` y `step` en un turno
 * con tools. Solo si el proveedor devolvió razonamiento (ADR-028 D9): que el
 * modo pida no razonar no garantiza que no llegue. Mismo shape que `token`: el
 * front concatena los `delta` en un campo aparte del mensaje y decide si
 * renderizarlos según el toggle de "Ver razonamiento" (display-only; el
 * backend SIEMPRE lo emite cuando hay).
 */
export const StreamReasoningSchema = z.object({
  delta: z.string(),
});
export type StreamReasoning = z.infer<typeof StreamReasoningSchema>;

/**
 * `event: step` — una tool del turno que arranca (`running`) o termina (`done`,
 * `error`, o `no_effect` si no falló pero no cambió nada: un alta frenada, un
 * borrado que espera confirmación), para que la cabecera del turno diga qué está haciendo Ynara
 * («Agendando…») en vez de «Pensando» (#598). Lleva SOLO el nombre de la tool
 * (`calendar.create_event`, `task.create_task`…), nunca sus argumentos ni su
 * resultado (regla #4a). Display-only: un cliente que no lo conoce lo ignora
 * (el parser descarta los eventos sin nombre conocido) y uno malformado se
 * descarta sin cortar el turno.
 */
export const StreamStepSchema = z.object({
  tool: z.string(),
  status: z.enum(["running", "done", "no_effect", "error"]),
});
export type StreamStep = z.infer<typeof StreamStepSchema>;

/**
 * `event: discard` — el texto que llegó hasta acá en el turno era el que el
 * modelo escribió antes de llamar una tool (ADR-040): no es la respuesta y no
 * se guarda, así que el front lo saca de la vista. Llega antes del `step` de
 * esa tool y el texto siguiente arranca sin separador. Sin datos: un campo
 * que un backend futuro agregue se ignora.
 */
export const StreamDiscardSchema = z.object({});
export type StreamDiscard = z.infer<typeof StreamDiscardSchema>;

/**
 * Un recuerdo que el turno tuvo a mano («Tenía a mano N recuerdos»). Mirror de
 * `MemoryRef` (`app/llm/schemas.py`): solo la capa y la referencia con que se pide a
 * `GET /v1/memory/{layer}/{ref}` (UUID en semantic/episodic, `key` en procedural).
 * Nunca el texto: se pide al desplegar y un 404 es «ya no está». `ref` nunca vacía, como
 * en Pydantic (`min_length=1`).
 */
export const MemoryRefSchema = z.object({
  layer: MemoryLayerSchema,
  ref: z.string().min(1),
});
export type MemoryRef = z.infer<typeof MemoryRefSchema>;

/** `event: done` — evento terminal, análogo del `ChatResponse` no-streaming. */
export const StreamDoneSchema = z.object({
  session_id: z.string(),
  actions: z.array(ActionSchema).default([]),
  finish_reason: z.string(),
  // El modo que respondió, como en `ChatResponseSchema`.
  mode: ModeSchema.optional(),
  // Los recuerdos del bloque de memoria del turno. `.default([])`: un backend anterior
  // no la manda y el parser SSE corta ante un `done` que no valida.
  memory_refs: z.array(MemoryRefSchema).default([]),
});
export type StreamDone = z.infer<typeof StreamDoneSchema>;

/** `event: error` — algo reventó mid-stream. Sin datos de usuario (regla #4). */
export const StreamErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
});
export type StreamError = z.infer<typeof StreamErrorSchema>;
