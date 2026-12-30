// Re-export desde @ynara/core (ADR-012): constantes y copy canned del chat,
// compartidos con mobile. Se mantiene `@/features/chat/constants` (y los
// `../constants` relativos) como superficie estable.
export {
  AGENT_MODES,
  cannedActions,
  cannedReply,
  isAgentMode,
  MODE_INTRO,
} from "@ynara/core/features/chat";

/**
 * El 429 de un turno que chocó con el de otra charla: el backend responde de a uno por
 * persona. No es del backend, que manda el 429 sin código: lo pone `liveTurns`.
 */
export const OTHER_TURN_CODE = "other_turn";

/** Lo mismo, si el turno en curso es de esta charla, en otra pestaña. */
export const OTHER_TAB_CODE = "other_tab";
