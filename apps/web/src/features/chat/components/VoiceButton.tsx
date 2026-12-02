"use client";

import { Diamond } from "@/components/ui/Diamond";
import { MODE_BY_ID, type ModeId } from "@/components/ui/modes";
import { cn } from "@/lib/cn";
import type { VoiceState } from "../useVoice";

/**
 * Botón de voz del composer: el diamante (la presencia de Ynara, skill
 * `ynara-interfaz` §4). Cada estado cambia una sola cosa: el fondo (grabando),
 * el relleno del diamante (hablando) o la opacidad (esperando).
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
  requesting: "Pidiendo permiso para el micrófono",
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
  // Mientras el chat responde un mensaje escrito solo se puede cortar la voz.
  const disabled = pending || (chatBusy && !speaking && !recording);

  return (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled}
      aria-label={LABELS[kind]}
      aria-pressed={recording || speaking}
      className={cn(
        "flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full",
        "transition-[background-color,transform] duration-[var(--duration-fast)] ease-[cubic-bezier(.22,1,.36,1)]",
        "active:scale-[0.96] disabled:cursor-not-allowed",
        !recording && "hover:bg-[var(--color-bg-soft)]",
      )}
      style={recording ? { backgroundColor: fillVar } : undefined}
    >
      <span
        className="flex transition-opacity duration-[var(--duration-fast)]"
        style={{ opacity: pending || disabled ? 0.5 : 1 }}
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
