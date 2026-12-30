import {
  type Action,
  AUTO_MODE,
  CHAT_STOPPED_CODE,
  type ChatInstruction,
  type ChatRequestMode,
  type ChatResponse,
  type MemoryRef,
  type Mode,
  type StreamStep,
} from "@ynara/shared-schemas";
import { create } from "zustand";
import { persist, type StateStorage } from "zustand/middleware";
import { CHATS_KEY, type ChatAccount, createChatPersistence, OWNED_CHATS_KEY } from "./persistence";
import { TURN_SEGMENT_SEPARATOR, type TurnActivity, type TurnStep } from "./turnActivity";

/**
 * Store de conversación del chat, compartido web + mobile (ADR-012).
 * Mapa de sesiones + mensajes por sesión + estado de streaming.
 *
 * El storage del `persist` se inyecta (web: localStorage; mobile: SecureStore).
 * Persistencia local (mock) hasta que el backend (M9) sea la fuente.
 * `streamStatus` es efímero: no se persiste.
 */

/**
 * Estado de un mensaje individual en la UI.
 *
 * `degraded`: turno en el que la IA NO estuvo disponible (`finish_reason ===
 * "degraded"`, ADR-027). El backend degrada a 200 con un texto enlatado; el
 * front lo DESCARTA y muestra un estado honesto "IA no disponible" (ver
 * `chatPausedCopy`). Es terminal y NO es `error`: el turno del usuario no falló,
 * la IA está pausada/caída.
 */
export type ChatMessageStatus =
  | "sending"
  | "streaming"
  | "done"
  | "error"
  | "degraded"
  | "canceled";

/** Un mensaje de la conversación tal como lo renderiza la UI. */
export type ChatUiMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  status: ChatMessageStatus;
  /** Solo en mensajes de assistant de los modos del alias `agente`. */
  actions?: Action[];
  /** Código del error del backend (mapea a copy humano) si status==="error". */
  errorCode?: string;
  /**
   * Razonamiento post-hoc del modelo (evento SSE `reasoning`), acumulado token
   * a token. EFÍMERO: se recibe por stream y se EXCLUYE de la persistencia
   * (`partialize`) para no inflar localStorage con cadenas largas. El front lo
   * muestra (colapsable "Pensando…") solo si el toggle web está ON.
   */
  reasoning?: string;
  /**
   * Lo que hace Ynara ahora, mientras el stream está abierto (la cabecera del
   * turno lo dice: «Pensando», «Agendando», «Escribiendo»). EFÍMERO como
   * `reasoning`: se borra al cerrar el stream y no se persiste.
   */
  activity?: TurnActivity;
  /**
   * Las tools que corrió el turno, en orden (solo el nombre y cómo terminó,
   * regla #4a). Se persiste: es el registro del turno («Agendó 1»), igual en
   * vivo y al volver a abrir la conversación.
   */
  steps?: TurnStep[];
  /**
   * Cuánto trabajó el turno sin escribir (pensar y correr tools, en todas las
   * vueltas), en ms: el «Pensó 2,4 s» del registro. Se persiste.
   */
  workMs?: number;
  /**
   * Desde cuándo (`Date.now()`) trabaja ahora sin escribir, o nada si está
   * escribiendo. EFÍMERO: se suma a `workMs` al cerrar y no se persiste.
   */
  workFrom?: number;
  /**
   * Por qué cerró el turno del assistant (`finish_reason` del `done`). Se
   * guarda para ofrecer «Seguir» cuando el modelo cortó por largo
   * (`"length"`); ausente en los turnos que no llegaron a un `done`.
   */
  finishReason?: string;
  /**
   * El modo en que se dio la respuesta (`mode` del `done` o de la respuesta,
   * ADR-035). Se persiste: con el modo automático cada respuesta puede venir de
   * un modo distinto, y «Repetir» o editar la vuelven a pedir en ese modo.
   */
  mode?: Mode;
  /** La respuesta llegó en una conversación en «Automático»: el modo lo eligió Ynara. */
  auto?: boolean;
  /**
   * La sesión del backend donde quedó guardada la respuesta (`session_id` del
   * `done`). Con «Automático» una conversación local puede abarcar varias:
   * repetir o editar solo pide olvidar turnos (`drop_last_turns`) si todos los
   * que reemplaza están en la sesión actual.
   */
  backendSessionId?: string;
  /**
   * Los recuerdos que el turno tuvo a mano (`memory_refs` del `done`): solo capa
   * y referencia, nunca el texto, que se pide al desplegar (`useMemoryRef`; un 404
   * es «ya no está»). Ausente si el turno no usó memoria. Se persisten solo los de
   * hechos y momentos, cuya referencia es un UUID opaco. Las costumbres
   * (procedural) no se guardan: su referencia es la `key`, texto libre que el
   * backend trata como no logueable.
   */
  memoryRefs?: MemoryRef[];
  /**
   * Hasta cuándo (`Date.now()`) espera el reintento de una pregunta que falló
   * con un 429 y `Retry-After`: «Reintentar» cuenta los segundos y se habilita
   * al llegar a cero. Ausente si el fallo no trajo plazo.
   */
  retryAt?: number;
  /**
   * Una pregunta detenida antes de que llegara la respuesta, con el pedido ya
   * aceptado por el backend: el turno sigue allá y se guarda (`_chat_stream.py`,
   * decisión 3). Es el id de la sesión del backend donde queda (la cabecera
   * `X-Chat-Session-Id` del 200). Mandarla de nuevo a esa sesión tiene que
   * reemplazarlo (`drop_last_turns: 1`) en vez de duplicarlo. Se anota apenas
   * llega el 200 y se borra al cerrar la respuesta: si el turno se corta en el medio (la
   * red, la app que se cierra), también hay que reemplazarlo.
   */
  replaceOnResend?: string;
  /**
   * `replaceOnResend` sin la confirmación del 200: el pedido salió y se cortó antes de saber
   * si llegó. Mandarla de nuevo reemplaza el turno si el backend lo guardó; si esa sesión ya
   * cerró, sale como cualquier mensaje.
   */
  resendUnsure?: true;
  /**
   * Una respuesta que se cortó porque la persona se fue de la pantalla (no la
   * detuvo): el backend la termina igual. Va con `status: "canceled"`.
   */
  leftScreen?: true;
  /**
   * La instrucción del botón que mandó la pregunta (una variante de
   * «Repetir», «Seguir» después de detener): viaja aparte de `text`, que es lo
   * que dijo la persona. Reintentar la manda de nuevo. Se persiste.
   */
  instruction?: ChatTurnInstruction;
  /**
   * Cuándo se creó (`Date.now()`): el hilo marca el cambio de día entre dos
   * mensajes. Los mensajes guardados antes de esto no lo tienen.
   */
  at?: number;
  /** La última señal de la pestaña que sigue esta respuesta (`keepStreamAlive`), mientras llega. */
  aliveAt?: number;
};

/**
 * La instrucción de un botón del chat, como viaja en el pedido (#633): el
 * backend arma lo que lee el modelo y no la guarda como palabras de la persona.
 * `continue_after`, solo con `"continue"`: las últimas palabras que leyó.
 */
export type ChatTurnInstruction = { instruction: ChatInstruction; continue_after?: string };

/**
 * Metadata de una sesión. `mode` es el modo de la sesión del backend que la
 * sigue (el de la última respuesta): con «Automático» cambia cuando el backend
 * elige otro modo, sin dejar de ser una sola conversación local.
 */
export type ChatSessionMeta = {
  id: string;
  mode: Mode;
  /**
   * Con qué modo salen los próximos mensajes, si la persona eligió uno distinto
   * de `mode` o «Automático» (`"auto"`, ADR-035). Sin él, salen en `mode`. Va
   * aparte de `mode` para que una respuesta que llega después de elegir no
   * pise la elección.
   */
  requestMode?: ChatRequestMode;
  createdAt: number;
  updatedAt: number;
  /** El título que le puso la persona; sin él, la conversación se llama por su primera pregunta. */
  title?: string;
  /** La persona la fijó: va arriba de todo y la poda del historial no la toca. */
  pinned?: boolean;
  /**
   * El id con que se le pide al backend crear una sesión para esta charla
   * (`new_session_id`), la primera o la de otro modo elegido a mano: si el pedido se corta
   * antes de la respuesta, el reintento sabe a cuál volver. Se va con la primera respuesta
   * entera. Las que abre «Automático» las nombra el backend.
   */
  firstBackendId?: string;
};

/** Cuántas conversaciones se pueden fijar a la vez. */
export const MAX_PINNED_SESSIONS = 5;

/** El largo máximo del título que pone la persona. */
export const SESSION_TITLE_MAX_LENGTH = 80;

/**
 * Qué pasó al renombrar: `done` lo guardó, `none` no cambió nada (en blanco o
 * igual al de antes) y `tooLong` lo rechazó por largo.
 */
export type RenameOutcome = "done" | "none" | "tooLong";

export type ChatStreamStatus = "idle" | "streaming" | "error";

type ChatState = {
  sessions: Record<string, ChatSessionMeta>;
  messages: Record<string, ChatUiMessage[]>;
  streamStatus: ChatStreamStatus;
};

type ChatActions = {
  /**
   * Crea una sesión nueva en el modo dado y devuelve su id. Con `auto`, la
   * conversación arranca en «Automático» y `mode` solo la tiñe hasta la primera
   * respuesta.
   */
  createSession: (mode: Mode, opts?: { auto?: boolean }) => string;
  /**
   * Agrega un mensaje del usuario (optimistic, status "sending"). `instruction`:
   * la del botón que lo mandó, si hay (ver `ChatUiMessage`).
   */
  appendUserMessage: (sessionId: string, text: string, instruction?: ChatTurnInstruction) => string;
  /** Agrega un mensaje del assistant ya completo (no-streaming). */
  appendAssistantMessage: (
    sessionId: string,
    message: { text: string; actions?: Action[]; status?: ChatMessageStatus },
  ) => string;
  /** Cambia el status de un mensaje (p. ej. "sending" → "done"/"error"). */
  setMessageStatus: (
    sessionId: string,
    messageId: string,
    status: ChatMessageStatus,
    errorCode?: string,
  ) => void;
  /**
   * Cierra el ciclo optimistic no-streaming en una sola transición: marca el
   * mensaje del usuario (`userMessageId`, hoy "sending") como "done" y agrega
   * la respuesta del assistant. Atómico para que la UI no vea estados
   * intermedios ni mensajes colgados en "sending".
   */
  applyChatResponse: (sessionId: string, userMessageId: string, response: ChatResponse) => void;
  setStreamStatus: (status: ChatStreamStatus) => void;
  /**
   * Abre un stream del assistant en UNA transición atómica (espejo de
   * `applyChatResponse`): cierra el mensaje del usuario (`userMessageId`,
   * hoy "sending") como "done", agrega un mensaje de assistant vacío en
   * "streaming", marca `streamStatus:"streaming"` y toca `updatedAt`.
   * Devuelve el id del mensaje de assistant nuevo (el destino de los deltas).
   */
  startAssistantStream: (sessionId: string, userMessageId: string) => string;
  /**
   * El backend aceptó el pedido (el 200): desde acá termina el turno y lo guarda en la
   * sesión `savedIn` pase lo que pase con el cliente. Queda en la pregunta como
   * `replaceOnResend` y se escribe ya, con el turno abierto, para que otra pestaña (o
   * esta, si se cierra) sepa que se está respondiendo y dónde. El parcial de un intento
   * anterior de la misma pregunta se va: esta respuesta lo reemplaza. `mode`: el modo de esa
   * sesión, que desde acá es la de la charla; en «Automático» recién lo dice el `done`.
   */
  acceptAssistantStream: (
    sessionId: string,
    userMessageId: string,
    assistantId: string,
    savedIn: string | null,
    mode?: Mode,
  ) => void;
  /**
   * El turno sigue: lo anota en la respuesta y lo guarda (con lo que llegó hasta acá), para
   * que otra pestaña no lo dé por muerto (`TURN_GRACE_MS`).
   */
  keepStreamAlive: (sessionId: string, assistantId: string) => void;
  /** Concatena un delta al texto del mensaje de assistant en curso (corre por token). */
  appendStreamDelta: (sessionId: string, assistantId: string, delta: string) => void;
  /**
   * Concatena un delta al RAZONAMIENTO del assistant en curso (espejo de
   * `appendStreamDelta`, corre por cada evento `reasoning`). Acumula en
   * `m.reasoning` sin tocar `m.text`. Efímero: no se persiste (ver partialize).
   * El razonamiento de una vuelta nueva del tool loop (después de una tool o de
   * texto) se separa del anterior con una línea en blanco.
   */
  appendReasoningDelta: (sessionId: string, assistantId: string, delta: string) => void;
  /**
   * Una tool del turno arranca (`running`: la cabecera dice su verbo) o termina
   * (`done`: queda marcada terminada; `error`: vuelve a pensar). Solo el nombre
   * (regla #4a). Una tool real tarda milisegundos: la cabecera sostiene el
   * verbo de una terminada `STEP_HOLD_MS` desde que arrancó, si antes no llega
   * razonamiento o texto.
   */
  setStreamStep: (sessionId: string, assistantId: string, step: StreamStep) => void;
  /**
   * Saca el texto del assistant en curso (evento `discard`, ADR-040): era el que
   * el modelo escribió antes de llamar una tool, que no es la respuesta ni se
   * guarda. La cabecera vuelve a «Pensando» hasta el `step` y el trabajo vuelve
   * a contar. Con el stream cerrado no hace nada.
   */
  discardStreamText: (sessionId: string, assistantId: string) => void;
  /**
   * Cierra el stream: assistant "streaming" → "done", adjunta `actions` si hay,
   * `streamStatus:"idle"` y toca `updatedAt`.
   *
   * `finishReason` viene del evento `done` del SSE. Si es `"degraded"` (ADR-027,
   * IA no disponible), el mensaje queda `status:"degraded"` con el texto enlatado
   * DESCARTADO (la UI muestra un estado honesto), no `"done"`.
   *
   * `text` reemplaza lo que se mostró por lo que guardó el backend (un turno
   * rechazado, `content_filter`: el parcial ya se vio pero no se guarda).
   */
  finishAssistantStream: (
    sessionId: string,
    assistantId: string,
    opts?: {
      actions?: Action[];
      finishReason?: string | null;
      mode?: Mode;
      /** Si el pedido salió en «Automático»: el modo lo eligió Ynara. */
      auto?: boolean;
      backendSessionId?: string;
      text?: string;
      /** Los recuerdos del turno (`memory_refs` del `done`). */
      memoryRefs?: MemoryRef[];
    },
  ) => void;
  /**
   * Cierra el stream con error. `streamStatus:"error"`. Para que el retry
   * existente siga funcionando (el botón "Reintentar" sale solo en un mensaje
   * `role==="user" && status==="error"`, ver MessageList), marca SIEMPRE el
   * mensaje del usuario como "error". Decisión sobre el placeholder del
   * assistant: si NO llegó ningún token (texto vacío) se descarta el
   * placeholder colgado; si ya llegó texto parcial se conserva ese parcial
   * marcado "error" (no se pierde lo que el usuario alcanzó a leer).
   *
   * `retryAfterSeconds`: el plazo del `Retry-After` de un 429. Queda en la
   * pregunta como `retryAt`; sin plazo, se borra el de un fallo anterior.
   * `accepted`: el backend había aceptado el pedido (falló después del 200).
   * Ese pedido ya olvidó lo que tenía que olvidar, así que la pregunta pierde
   * `replaceOnResend`; si falló antes (un 429, la red), lo conserva.
   * `savedIn`: se cortó la conexión con el pedido aceptado, o antes de saberlo (sin
   * `accepted`: `resendUnsure`). El backend sigue y guarda el turno en esa sesión: la
   * pregunta queda con `replaceOnResend`.
   * `mode`: el backend revirtió el turno, y la charla vuelve a la sesión de antes, con su modo.
   */
  failAssistantStream: (
    sessionId: string,
    assistantId: string,
    errorCode?: string,
    opts?: {
      retryAfterSeconds?: number | null;
      accepted?: boolean;
      savedIn?: string | null;
      mode?: Mode | undefined;
    },
  ) => void;
  /**
   * Cancela el stream (path del AbortController): si llegó texto parcial, el
   * mensaje del assistant queda "canceled" conservándolo; si NO llegó ningún
   * token, se descarta el placeholder vacío (mismo criterio que
   * `failAssistantStream`, para no dejar una burbuja vacía y muda).
   * `streamStatus:"idle"`.
   *
   * Sin texto, la pregunta del turno queda en el hilo como detenida (error
   * `stopped`, para mandarla de nuevo), no huérfana. `savedIn`: el backend ya
   * aceptó el pedido y guarda el turno igual, en esa sesión; la pregunta queda
   * con `replaceOnResend` (`unsure`: no se sabe si lo aceptó). `left`: se cortó porque la persona se fue de la
   * pantalla; el parcial queda con `leftScreen`.
   */
  cancelAssistantStream: (
    sessionId: string,
    assistantId: string,
    opts?: { savedIn?: string | null; unsure?: boolean; left?: boolean },
  ) => void;
  /**
   * Vuelve a preguntar desde un mensaje del usuario: descarta todo lo que vino
   * después, le cambia el texto si se pasa `text` (editar) y lo deja en
   * "sending", listo para `startAssistantStream`. Sirve para «Repetir» (sin
   * texto: la misma pregunta) y para editar una pregunta. `instruction`: la de
   * una variante de «Repetir»; sin ella, el mensaje pierde la que tenía.
   * Devuelve el texto con que queda a la vista, o `null` si el mensaje no
   * existe o no es del usuario.
   */
  rewindToUserMessage: (
    sessionId: string,
    messageId: string,
    text?: string,
    instruction?: ChatTurnInstruction,
  ) => string | null;
  /**
   * Deshace un `rewindToUserMessage` que el backend rechazó (409
   * `session_ended`: la sesión que tenía esos turnos ya cerró): vuelve el hilo
   * de antes, entero, y deja la pregunta (con su texto, editado o no, y su
   * instrucción) al final como un mensaje fallido con `errorCode`, para que la
   * persona la mande como mensaje nuevo si quiere.
   */
  undoRewind: (
    sessionId: string,
    previous: ChatUiMessage[],
    text: string,
    errorCode: string,
    instruction?: ChatTurnInstruction,
  ) => void;
  /**
   * Cambia el modo de los próximos mensajes de la conversación (`requestMode`):
   * `"auto"` la pasa a «Automático»; un modo la fija en él. No abre otra
   * conversación: si el modo no es el de la sesión del backend, el próximo
   * turno sale sin `session_id` y el backend abre una (`chatTurnTarget`).
   */
  setSessionMode: (sessionId: string, mode: ChatRequestMode) => void;
  /**
   * Le pone a la conversación el título que escribió la persona (sin espacios
   * de más). No toca `updatedAt`: renombrar no la vuelve reciente.
   */
  renameSession: (sessionId: string, title: string) => RenameOutcome;
  /**
   * Fija o desfija una conversación. Devuelve `false` si no se pudo fijar
   * porque ya hay `MAX_PINNED_SESSIONS` fijadas (o la sesión no existe).
   */
  setSessionPinned: (sessionId: string, pinned: boolean) => boolean;
  /** Otro `firstBackendId`: el backend no pudo usar el que había, o va a abrir otra sesión. */
  renewFirstBackendId: (sessionId: string) => string;
  /** Borra la conversación y sus mensajes de este dispositivo. */
  deleteSession: (sessionId: string) => void;
  reset: () => void;
};

type SetChat = (change: (s: ChatState) => ChatState | Partial<ChatState>) => void;

const initialState: ChatState = {
  sessions: {},
  messages: {},
  streamStatus: "idle",
};

/**
 * UUID SSR-safe: solo se llama desde handlers de cliente, nunca en render.
 *
 * Usa `crypto.randomUUID` cuando está disponible, pero cae a un v4 armado con
 * `crypto.getRandomValues` cuando NO lo está: `randomUUID` solo existe en
 * *secure contexts* (https:// o localhost), así que sobre `http://` por una IP de
 * LAN (ej. entrando desde otro equipo por `192.168.0.10:3000`) sería `undefined` y
 * el chat rompería al crear sesión. `getRandomValues` sí está en contextos
 * no-seguros, así que el fallback mantiene el chat funcional en ese escenario.
 */
function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  // `byte` del forEach es `number` (no `number | undefined`), así esto no choca con
  // `noUncheckedIndexedAccess`. v4: version (0100) en el byte 6; variant (10) en el 8.
  const hex: string[] = [];
  bytes.forEach((byte, i) => {
    let b = byte;
    if (i === 6) b = (b & 0x0f) | 0x40;
    if (i === 8) b = (b & 0x3f) | 0x80;
    hex.push(b.toString(16).padStart(2, "0"));
  });
  return (
    `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}` +
    `-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`
  );
}

/**
 * Crea el store de chat sobre el `storage` provisto. Cada app lo instancia una
 * vez con el storage de su plataforma. `account`: de quién son las charlas, si el
 * storage lo comparten varias pestañas (ver `createChatPersistence`).
 */
export function createChatStore(storage: StateStorage, account?: ChatAccount) {
  // Prendido solo mientras se aplica un cambio del stream: esos no se escriben
  // (serían todo el historial en cada token). No mira `streamStatus`: puede
  // haber dos conversaciones respondiendo a la vez, y borrar o renombrar otra
  // mientras tanto tiene que guardarse ya.
  let applyingStream = false;
  const setUnsaved = (set: SetChat, change: Parameters<SetChat>[0]) => {
    applyingStream = true;
    try {
      set(change);
    } finally {
      applyingStream = false;
    }
  };
  const saved = createChatPersistence(storage, () => applyingStream, account);
  return create<ChatState & ChatActions>()(
    persist(
      (set, get) => ({
        ...initialState,

        createSession: (mode, opts) => {
          const id = newId();
          const now = Date.now();
          const meta: ChatSessionMeta = {
            id,
            mode,
            createdAt: now,
            updatedAt: now,
            firstBackendId: newId(),
          };
          if (opts?.auto) meta.requestMode = AUTO_MODE;
          set((s) => ({
            sessions: { ...s.sessions, [id]: meta },
            messages: { ...s.messages, [id]: [] },
            // Sesión nueva arranca sin stream en curso (relevante en streaming,
            // cuando un stream anterior podría quedar "streaming").
            streamStatus: "idle",
          }));
          return id;
        },

        appendUserMessage: (sessionId, text, instruction) => {
          const id = newId();
          set((s) =>
            appendMessage(s, sessionId, {
              id,
              role: "user",
              text,
              status: "sending",
              ...(instruction !== undefined ? { instruction } : {}),
            }),
          );
          return id;
        },

        appendAssistantMessage: (sessionId, message) => {
          const id = newId();
          set((s) =>
            appendMessage(s, sessionId, {
              id,
              role: "assistant",
              text: message.text,
              status: message.status ?? "done",
              actions: message.actions,
            }),
          );
          return id;
        },

        setMessageStatus: (sessionId, messageId, status, errorCode) =>
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            return {
              messages: {
                ...s.messages,
                [sessionId]: list.map((m) =>
                  m.id === messageId ? { ...m, status, errorCode } : m,
                ),
              },
              // Reintentar es usarla: otra pestaña ve que esa pregunta acaba de salir.
              ...(status === "sending" && s.sessions[sessionId]
                ? {
                    sessions: {
                      ...s.sessions,
                      [sessionId]: { ...s.sessions[sessionId], updatedAt: Date.now() },
                    },
                  }
                : {}),
            };
          }),

        applyChatResponse: (sessionId, userMessageId, response) =>
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            // 1) Cerrar el mensaje optimistic del usuario (sending → done).
            const userClosed = list.map((m) =>
              m.id === userMessageId ? { ...m, status: "done" as const } : m,
            );
            // 2) Agregar la respuesta del assistant. Paridad con el streaming
            //    (finishAssistantStream): finish_reason="degraded" (ADR-027) => IA
            //    no disponible; descartamos el texto enlatado y marcamos el turno
            //    "degraded" (estado honesto), no "done".
            const degraded = response.finish_reason === "degraded";
            const assistant: ChatUiMessage = {
              id: newId(),
              role: "assistant",
              text: degraded ? "" : response.text,
              status: degraded ? "degraded" : "done",
              actions: !degraded && response.actions.length > 0 ? response.actions : undefined,
              finishReason: response.finish_reason ?? undefined,
              at: Date.now(),
            };
            const session = s.sessions[sessionId];
            if (response.mode && !degraded) stampMode(assistant, response.mode, isAuto(session));
            if (!degraded) assistant.backendSessionId = response.session_id;
            return {
              messages: { ...s.messages, [sessionId]: [...userClosed, assistant] },
              sessions: session
                ? {
                    ...s.sessions,
                    [sessionId]: followMode(session, response.mode),
                  }
                : s.sessions,
            };
          }),

        setStreamStatus: (streamStatus) => set({ streamStatus }),

        startAssistantStream: (sessionId, userMessageId) => {
          const assistantId = newId();
          saved.own.add(userMessageId).add(assistantId);
          setUnsaved(set, (s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            // 1) Cerrar el optimistic del usuario (sending → done).
            const userClosed = list.map((m) =>
              m.id === userMessageId ? { ...m, status: "done" as const } : m,
            );
            // 2) Placeholder de assistant en "streaming" (texto vacío). Se crea
            //    de entrada para que la UI muestre la respuesta en curso de
            //    inmediato (affordance optimista), antes del primer token.
            const assistant: ChatUiMessage = {
              id: assistantId,
              role: "assistant",
              text: "",
              // Razonamiento arranca vacío: si el modelo razona, los eventos
              // `reasoning` lo van llenando vía appendReasoningDelta (efímero).
              reasoning: "",
              status: "streaming",
              activity: { kind: "thinking" },
              // El trabajo se cuenta desde el primer razonamiento o la primera
              // tool, no desde el envío: la espera de la red y del primer token
              // no es pensar.
              workMs: 0,
              at: Date.now(),
            };
            const session = s.sessions[sessionId];
            return {
              messages: { ...s.messages, [sessionId]: [...userClosed, assistant] },
              sessions: session
                ? { ...s.sessions, [sessionId]: { ...session, updatedAt: Date.now() } }
                : s.sessions,
              streamStatus: "streaming",
            };
          });
          return assistantId;
        },

        acceptAssistantStream: (sessionId, userMessageId, assistantId, savedIn, mode) => {
          saved.supersede(userMessageId);
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            const from = list.findIndex((m) => m.id === userMessageId);
            const at = list.findIndex((m) => m.id === assistantId);
            const retried = from !== -1 && !list.slice(from + 1, at).some((m) => m.role === "user");
            const session = s.sessions[sessionId];
            return {
              // Lo elegido (`requestMode`) queda hasta la respuesta entera (`followMode`).
              sessions:
                session && savedIn && mode
                  ? { ...s.sessions, [sessionId]: { ...session, mode } }
                  : s.sessions,
              messages: {
                ...s.messages,
                [sessionId]: list
                  .filter((_, i) => !(retried && i > from && i < at))
                  .map((m) => {
                    if (m.id !== userMessageId) return m;
                    const question = withoutResendMark(m);
                    return savedIn ? { ...question, replaceOnResend: savedIn } : question;
                  }),
              },
            };
          });
        },

        keepStreamAlive: (sessionId, assistantId) =>
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            return {
              messages: {
                ...s.messages,
                [sessionId]: list.map((m) =>
                  m.id === assistantId && m.status === "streaming"
                    ? { ...m, aliveAt: Date.now() }
                    : m,
                ),
              },
            };
          }),

        appendStreamDelta: (sessionId, assistantId, delta) =>
          setUnsaved(set, (s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            return {
              messages: {
                ...s.messages,
                [sessionId]: list.map((m) =>
                  m.id === assistantId && delta !== ""
                    ? // Solo espacio (el separador de un tramo) todavía no es escribir.
                      delta.trim() === ""
                      ? { ...m, text: m.text + delta }
                      : {
                          ...settleWork(m),
                          text: m.text + delta,
                          activity: { kind: "writing" as const },
                        }
                    : m,
                ),
              },
            };
          }),

        appendReasoningDelta: (sessionId, assistantId, delta) =>
          setUnsaved(set, (s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            return {
              messages: {
                ...s.messages,
                [sessionId]: list.map((m) => {
                  if (m.id !== assistantId || delta === "") return m;
                  const before = m.reasoning ?? "";
                  // Vuelve a razonar después de una tool o de escribir: otra vuelta.
                  const opens = before !== "" && m.activity?.kind !== "reasoning";
                  return {
                    ...m,
                    reasoning: before + (opens ? TURN_SEGMENT_SEPARATOR : "") + delta,
                    activity: { kind: "reasoning" as const },
                    workFrom: m.workFrom ?? Date.now(),
                  };
                }),
              },
            };
          }),

        setStreamStep: (sessionId, assistantId, step) =>
          setUnsaved(set, (s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            return {
              messages: {
                ...s.messages,
                [sessionId]: list.map((m) =>
                  m.id === assistantId && m.status === "streaming"
                    ? {
                        ...m,
                        activity: afterStep(m.activity, step),
                        steps: withStep(m.steps, step),
                        workFrom: m.workFrom ?? Date.now(),
                      }
                    : m,
                ),
              },
            };
          }),

        discardStreamText: (sessionId, assistantId) =>
          setUnsaved(set, (s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            return {
              messages: {
                ...s.messages,
                [sessionId]: list.map((m) =>
                  m.id === assistantId && m.status === "streaming"
                    ? {
                        ...m,
                        text: "",
                        activity: { kind: "thinking" as const },
                        workFrom: m.workFrom ?? Date.now(),
                      }
                    : m,
                ),
              },
            };
          }),

        finishAssistantStream: (sessionId, assistantId, opts) =>
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            const actions = opts?.actions;
            // finish_reason="degraded" (ADR-027): la IA no estuvo disponible. El
            // backend ya devolvió 200 con un texto enlatado (que durante el
            // stream se acumuló en m.text); lo DESCARTAMOS —parece una respuesta
            // real y sería mentira— y marcamos el turno "degraded" para que la UI
            // muestre un estado honesto. No es "error": el turno del user no
            // falló, la IA está pausada/caída.
            // Micro-flicker aceptado (fase 1a): si el transporte entrega el texto
            // enlatado y el `done` en reads separados, puede pintarse 1 frame del
            // enlatado antes de que este descarte lo borre. El buffering fino (no
            // pintar hasta el done) queda para una fase posterior.
            const degraded = opts?.finishReason === "degraded";
            const questionId = questionOf(list, assistantId)?.id;
            const closed = list.map((m) => {
              // Otra pestaña pudo darlo por muerto y fallar al reintentar: ya está contestada.
              if (m.id === questionId) return answered(m);
              if (m.id !== assistantId) return m.status === "done" ? withoutResendMark(m) : m;
              const rest = withoutActivity(m);
              if (degraded) {
                return { ...rest, status: "degraded" as const, text: "", actions: undefined };
              }
              const done: ChatUiMessage = {
                ...rest,
                text: opts?.text ?? m.text,
                status: "done" as const,
                actions: actions && actions.length > 0 ? actions : m.actions,
                finishReason: opts?.finishReason ?? undefined,
              };
              if (opts?.mode) {
                stampMode(done, opts.mode, opts.auto ?? isAuto(s.sessions[sessionId]));
              }
              if (opts?.backendSessionId) done.backendSessionId = opts.backendSessionId;
              const refs = (opts?.memoryRefs ?? [])
                .filter(({ layer }) => layer !== "procedural")
                .map(({ layer, ref }) => ({ layer, ref }));
              if (refs.length > 0) done.memoryRefs = refs;
              return done;
            });
            const session = s.sessions[sessionId];
            const followed = session && followMode(session, opts?.mode);
            if (opts?.backendSessionId) delete followed?.firstBackendId;
            return {
              messages: { ...s.messages, [sessionId]: closed },
              sessions: followed ? { ...s.sessions, [sessionId]: followed } : s.sessions,
              streamStatus: "idle",
            };
          }),

        failAssistantStream: (sessionId, assistantId, errorCode, opts) =>
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            const assistantIdx = list.findIndex((m) => m.id === assistantId);
            const assistant = assistantIdx === -1 ? undefined : list[assistantIdx];
            const hasPartial = (assistant?.text.length ?? 0) > 0;
            // El user del turno que falló es el `role==="user"` más cercano ANTES
            // del placeholder de assistant —NO el "último user" global. Con varios
            // turnos en la sesión, "último user" podría marcar el turno equivocado;
            // anclar al assistant del stream lo vuelve correcto. Lo resolvemos a un
            // id (no a un índice) porque `trimmed` puede descartar el placeholder y
            // correr los índices.
            const turnUserId = questionOf(list, assistantId)?.id;
            // Un reintento que falla cuando la respuesta ya llegó en otra pestaña.
            const from = list.findIndex((m) => m.id === turnUserId);
            const isAnswered = list.slice(from + 1, assistantIdx).some((m) => m.status === "done");
            // Si NO llegó texto, descartamos el placeholder vacío del assistant
            // (no tiene nada que mostrar). Si llegó parcial, lo conservamos
            // marcado "error" (no se pierde lo que el usuario alcanzó a leer).
            const trimmed = hasPartial
              ? list.map((m) =>
                  m.id === assistantId
                    ? { ...withoutActivity(m), status: "error" as const, errorCode }
                    : m,
                )
              : list.filter((m) => m.id !== assistantId);
            // Marcamos el user del turno "error" (startAssistantStream lo había
            // cerrado en "done"), así el retry de MessageList (user + error)
            // reaparece y se puede reintentar el envío.
            const withUserError =
              turnUserId === undefined
                ? trimmed
                : trimmed.map((m) => {
                    if (m.id !== turnUserId) return m;
                    if (isAnswered) return answered(m);
                    const { retryAt: _old, ...failed } = withResendMark(
                      opts?.accepted ? withoutResendMark(m) : m,
                      opts?.savedIn,
                      !opts?.accepted,
                    );
                    const seconds = opts?.retryAfterSeconds;
                    return {
                      ...failed,
                      status: "error" as const,
                      errorCode,
                      ...(seconds ? { retryAt: Date.now() + seconds * 1000 } : {}),
                    };
                  });
            const session = s.sessions[sessionId];
            return {
              messages: { ...s.messages, [sessionId]: withUserError },
              sessions: session
                ? {
                    ...s.sessions,
                    [sessionId]: {
                      ...session,
                      mode: opts?.mode ?? session.mode,
                      updatedAt: Date.now(),
                    },
                  }
                : s.sessions,
              streamStatus: "error",
            };
          }),

        cancelAssistantStream: (sessionId, assistantId, opts) =>
          set((s) => {
            const list = s.messages[sessionId];
            if (!list) return s;
            const assistantIdx = list.findIndex((m) => m.id === assistantId);
            const assistant = assistantIdx === -1 ? undefined : list[assistantIdx];
            const hasPartial = (assistant?.text.length ?? 0) > 0;
            // Con parcial: lo conservamos marcado "canceled". Sin ningún token:
            // descartamos el placeholder vacío (si no, queda una burbuja vacía y
            // muda en la conversación). Mismo criterio que failAssistantStream.
            // Sin parcial, la pregunta del turno (justo antes del placeholder)
            // queda detenida, para mandarla de nuevo.
            const questionId = hasPartial ? undefined : list[assistantIdx - 1]?.id;
            const next = hasPartial
              ? list.map((m) =>
                  m.id === assistantId
                    ? {
                        ...withoutActivity(m),
                        status: "canceled" as const,
                        ...(opts?.left ? { leftScreen: true as const } : {}),
                      }
                    : m.status === "done"
                      ? withoutResendMark(m)
                      : m,
                )
              : list
                  .filter((m) => m.id !== assistantId)
                  .map((m) =>
                    m.id === questionId && m.role === "user"
                      ? {
                          ...withResendMark(m, opts?.savedIn, opts?.unsure),
                          status: "error" as const,
                          errorCode: CHAT_STOPPED_CODE,
                          retryAt: undefined,
                        }
                      : m,
                  );
            const session = s.sessions[sessionId];
            return {
              messages: { ...s.messages, [sessionId]: next },
              sessions: session
                ? { ...s.sessions, [sessionId]: { ...session, updatedAt: Date.now() } }
                : s.sessions,
              streamStatus: "idle",
            };
          }),

        rewindToUserMessage: (sessionId, messageId, text, instruction) => {
          let kept: string | null = null;
          set((s) => {
            const list = s.messages[sessionId];
            const idx = list?.findIndex((m) => m.id === messageId) ?? -1;
            const target = idx === -1 ? undefined : list?.[idx];
            if (!list || target?.role !== "user") return s;
            kept = text ?? target.text;
            const rewound: ChatUiMessage = {
              id: target.id,
              role: "user",
              text: kept,
              status: "sending",
              at: Date.now(),
              ...(instruction !== undefined ? { instruction } : {}),
            };
            const session = s.sessions[sessionId];
            return {
              messages: { ...s.messages, [sessionId]: [...list.slice(0, idx), rewound] },
              sessions: session
                ? { ...s.sessions, [sessionId]: { ...session, updatedAt: Date.now() } }
                : s.sessions,
            };
          });
          return kept;
        },

        setSessionMode: (sessionId, mode) =>
          set((s) => {
            const session = s.sessions[sessionId];
            if (!session || (session.requestMode ?? session.mode) === mode) return s;
            return { sessions: { ...s.sessions, [sessionId]: { ...session, requestMode: mode } } };
          }),

        undoRewind: (sessionId, previous, text, errorCode, instruction) =>
          set((s) => {
            if (!s.sessions[sessionId]) return s;
            const failed: ChatUiMessage = {
              id: newId(),
              role: "user",
              text,
              status: "error",
              errorCode,
              at: Date.now(),
              ...(instruction !== undefined ? { instruction } : {}),
            };
            return { messages: { ...s.messages, [sessionId]: [...previous, failed] } };
          }),

        renameSession: (sessionId, title) => {
          const session = get().sessions[sessionId];
          const next = title.trim();
          if (!session || next === "" || next === session.title) return "none";
          if (next.length > SESSION_TITLE_MAX_LENGTH) return "tooLong";
          set((s) => ({ sessions: { ...s.sessions, [sessionId]: { ...session, title: next } } }));
          return "done";
        },

        setSessionPinned: (sessionId, pinned) => {
          const { sessions } = get();
          const session = sessions[sessionId];
          if (!session) return false;
          if (Boolean(session.pinned) === pinned) return true;
          const count = Object.values(sessions).filter((x) => x.pinned).length;
          if (pinned && count >= MAX_PINNED_SESSIONS) return false;
          set((s) => ({ sessions: { ...s.sessions, [sessionId]: { ...session, pinned } } }));
          return true;
        },

        renewFirstBackendId: (sessionId) => {
          const firstBackendId = newId();
          set((s) => {
            const session = s.sessions[sessionId];
            if (!session) return s;
            return { sessions: { ...s.sessions, [sessionId]: { ...session, firstBackendId } } };
          });
          return firstBackendId;
        },

        deleteSession: (sessionId) =>
          set((s) => {
            if (!s.sessions[sessionId]) return s;
            const { [sessionId]: _gone, ...sessions } = s.sessions;
            const { [sessionId]: _list, ...messages } = s.messages;
            return { sessions, messages };
          }),

        reset: () => {
          saved.wipe();
          set(initialState);
        },
      }),
      {
        name: account ? OWNED_CHATS_KEY : CHATS_KEY,
        storage: saved.storage,
        // streamStatus es efímero: se omite de la persistencia. Los topes y lo que no se
        // guarda de cada mensaje los aplica la escritura (`pruneChatHistory`).
        partialize: ({ sessions, messages }) => ({ sessions, messages }),
        // Si la app se cerró con un turno abierto, el status del mensaje (que sí se
        // guarda) quedó en "streaming" o "sending" sin nadie que lo siga: la
        // burbuja quedaría colgada y sin «Reintentar». `read` lo baja a uno terminal,
        // sin tocar los turnos que esta pestaña, u otra, tiene abiertos.
        merge: (stored, current) => ({ ...current, ...saved.read(stored, current) }),
      },
    ),
  );
}

/**
 * Lo que hace Ynara después de un `step`: `running` arranca la tool; `done` la
 * marca terminada (la cabecera sostiene su verbo un momento, `STEP_HOLD_MS`) y
 * `error` vuelve a pensar, sin sostener el verbo de algo que no se hizo. Un
 * `done` o `error` de otra tool que la que corre no cambia nada.
 */
function afterStep(current: TurnActivity | undefined, step: StreamStep): TurnActivity | undefined {
  if (step.status === "running") return { kind: "step", tool: step.tool, at: Date.now() };
  if (current?.kind !== "step" || current.tool !== step.tool) return current;
  return step.status === "done" ? { ...current, done: true } : { kind: "thinking" };
}

/**
 * Los pasos después de un `step`: `running` agrega uno; `done` o `error`
 * cierran el último de esa tool que seguía corriendo.
 */
function withStep(steps: TurnStep[] | undefined, step: StreamStep): TurnStep[] {
  const list = steps ?? [];
  if (step.status === "running") return [...list, { tool: step.tool, status: "running" }];
  let at = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.tool === step.tool && list[i]?.status === "running") {
      at = i;
      break;
    }
  }
  if (at === -1) return list;
  return list.map((s, i) => (i === at ? { ...s, status: step.status } : s));
}

/**
 * Suma a `workMs` el tramo que estaba trabajando sin escribir (si había uno)
 * y lo cierra: empieza a escribir, o el stream cerró.
 */
function settleWork(message: ChatUiMessage): ChatUiMessage {
  if (message.workFrom === undefined) return message;
  const { workFrom, ...rest } = message;
  return { ...rest, workMs: (message.workMs ?? 0) + Math.max(0, Date.now() - workFrom) };
}

/** El mensaje sin lo que hacía Ynara: el stream ya cerró (y el trabajo queda sumado). */
function withoutActivity(message: ChatUiMessage): ChatUiMessage {
  const { activity: _gone, aliveAt: _alive, ...rest } = settleWork(message);
  return rest;
}

/** La pregunta sin `replaceOnResend`: su turno cerró y no hay qué reemplazar. */
function withoutResendMark(message: ChatUiMessage): ChatUiMessage {
  if (message.replaceOnResend === undefined) return message;
  const { replaceOnResend: _gone, resendUnsure: _unsure, ...rest } = message;
  return rest;
}

/** La pregunta con la sesión donde quedó su turno; una marca confirmada no baja a dudosa. */
function withResendMark(
  message: ChatUiMessage,
  savedIn: string | null | undefined,
  unsure = false,
): ChatUiMessage {
  if (!savedIn || (unsure && message.replaceOnResend === savedIn)) return message;
  const marked = { ...withoutResendMark(message), replaceOnResend: savedIn };
  return unsure ? { ...marked, resendUnsure: true } : marked;
}

/** La pregunta con su respuesta entera: sin fallo ni nada que reemplazar. */
function answered(message: ChatUiMessage): ChatUiMessage {
  if (message.status === "done") return withoutResendMark(message);
  const { errorCode: _code, retryAt: _retry, ...rest } = withoutResendMark(message);
  return { ...rest, status: "done" };
}

/** La pregunta que contesta `assistantId`: la más cercana antes de esa respuesta. */
function questionOf(list: ChatUiMessage[], assistantId: string): ChatUiMessage | undefined {
  const at = list.findIndex((m) => m.id === assistantId);
  return list
    .slice(0, Math.max(0, at))
    .filter((m) => m.role === "user")
    .at(-1);
}

/**
 * Anota en la respuesta el modo en que se dio y si lo eligió Ynara (el pedido
 * salió en «Automático»). Muta `message`, que es una copia nueva.
 */
function stampMode(message: ChatUiMessage, mode: Mode, auto: boolean) {
  message.mode = mode;
  if (auto) message.auto = true;
}

/** Si la conversación pide en «Automático» (cuando no se sabe cómo salió el pedido). */
function isAuto(session: ChatSessionMeta | undefined): boolean {
  return session?.requestMode === AUTO_MODE;
}

/**
 * La sesión después de una respuesta: toca `updatedAt` y sigue al modo que
 * respondió, que es el de la sesión del backend a la que apunta ahora. Si la
 * persona había elegido justo ese modo, la elección ya está cumplida.
 */
function followMode(session: ChatSessionMeta, mode: Mode | undefined): ChatSessionMeta {
  const next = { ...session, updatedAt: Date.now() };
  if (!mode) return next;
  next.mode = mode;
  if (next.requestMode === mode) delete next.requestMode;
  return next;
}

/**
 * El modo con que se ve la conversación (fondo, orbe, campo): el que eligió la
 * persona para los próximos mensajes o, en «Automático», el de la última
 * respuesta.
 */
export function displayMode(session: Pick<ChatSessionMeta, "mode" | "requestMode">): Mode {
  return session.requestMode && session.requestMode !== AUTO_MODE
    ? session.requestMode
    : session.mode;
}

/** Agrega un mensaje a una sesión y toca su `updatedAt` (usa `Date.now()`). */
function appendMessage(
  state: ChatState,
  sessionId: string,
  message: ChatUiMessage,
): Pick<ChatState, "messages" | "sessions"> {
  const list = state.messages[sessionId] ?? [];
  const session = state.sessions[sessionId];
  return {
    messages: { ...state.messages, [sessionId]: [...list, { at: Date.now(), ...message }] },
    sessions: session
      ? { ...state.sessions, [sessionId]: { ...session, updatedAt: Date.now() } }
      : state.sessions,
  };
}
