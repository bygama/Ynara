"use client";

import { Diamond } from "@/components/ui/Diamond";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import type { VoiceState } from "../useVoice";

/**
 * Botón de voz del composer: el diamante (la presencia de Ynara, skill
 * `ynara-interfaz` §4). Cada estado cambia una sola cosa: el fondo (grabando),
 * el relleno del diamante (hablando) o la opacidad (esperando).
 *
 * Nunca `disabled`: un botón deshabilitado suelta el foco al `<body>` en cada
 * turno hablado. Cuando no hay nada que hacer va `aria-disabled` y el toque se
 * ignora. El nombre accesible cambia con el estado (sin `aria-pressed`, que
 * con un nombre cambiante se anuncia doble).
 */
type Props = {
  state: VoiceState;
  mode: ModeId;
  onPress: () => void;
  /** El chat está respondiendo un mensaje escrito: no se puede empezar una toma. */
  chatBusy: boolean;
};

const LABELS: Record<VoiceState["kind"], string> = {
  idle: "Hablarle a Ynara",
  requesting: "Cancelar el pedido de micrófono",
  denied: "Hablarle a Ynara",
  recording: "Terminar y enviar",
  transcribing: "Transcribiendo",
  waiting: "Esperando la respuesta",
  speaking: "Cortar la voz",
  error: "Hablarle a Ynara",
};

export function VoiceButton({ state, mode, onPress, chatBusy }: Props) {
  const { tintVar, fillVar } = MODE_BY_ID[mode];
  const kind = state.kind;
  const recording = kind === "recording";
  const speaking = kind === "speaking";
  const pending = kind === "requesting" || kind === "transcribing" || kind === "waiting";
  // Transcribiendo o esperando no hay nada que tocar; mientras el chat responde
  // un mensaje escrito, tampoco se puede empezar una toma. En `requesting` el
  // toque sí vale: cancela un permiso que nadie contesta.
  const inert =
    kind === "transcribing" ||
    kind === "waiting" ||
    (chatBusy && (kind === "idle" || kind === "denied" || kind === "error"));

  return (
    <button
      type="button"
      onClick={() => {
        if (!inert) onPress();
      }}
      aria-disabled={inert || undefined}
      aria-label={LABELS[kind]}
      className={cn(
        "flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full",
        "transition-[background-color,transform] duration-[var(--duration-fast)] ease-[cubic-bezier(.22,1,.36,1)]",
        inert ? "cursor-not-allowed" : "active:scale-[0.96]",
        !recording && !inert && "hover:bg-[var(--color-bg-soft)]",
      )}
      style={recording ? { backgroundColor: fillVar } : undefined}
    >
      <span
        className="flex transition-opacity duration-[var(--duration-fast)]"
        style={{ opacity: pending || inert ? 0.5 : 1 }}
      >
        <Diamond
          size={13}
          color={recording ? "var(--color-on-dark)" : tintVar}
          variant={recording || speaking ? "solid" : "outline"}
        />
      </span>
    </button>
  );
}

/**
 * Lo que está pasando con la voz, en una línea que lee el lector de pantalla.
 * Vacía en reposo y mientras Ynara responde (el chat ya lo muestra).
 */
export function voiceStatusText(state: VoiceState): string {
  switch (state.kind) {
    case "requesting":
      return "Pidiendo permiso para el micrófono…";
    case "denied":
      return "No tengo permiso para usar el micrófono. Habilitalo en el navegador.";
    case "recording":
      return "Te escucho. Tocá el diamante para enviar.";
    case "transcribing":
      return "Transcribiendo…";
    case "speaking":
      return "Tocá el diamante para cortar la voz.";
    case "error":
      return state.message;
    default:
      return "";
  }
}
