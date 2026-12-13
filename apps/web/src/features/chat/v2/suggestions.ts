import type { ModeId } from "@/components/ui/modes";

/**
 * Sugerencias del inicio del chat en el diseño nuevo (demo `data.js → PROMPTS`):
 * cada una lleva su modo, que se ve en la fila y es con el que sale (un pedido de
 * agenda va a Productividad aunque la persona venga de Estudio). Solo piden lo que
 * Ynara hace hoy: los modos de charla (estudio, bienestar, vida) no agendan.
 */
export type ChatSuggestion = { mode: ModeId; label: string; text: string };

export const CHAT_SUGGESTIONS: readonly ChatSuggestion[] = [
  { mode: "productividad", label: "Organizar", text: "¿Cómo viene mi día?" },
  { mode: "productividad", label: "Agendar", text: "Agendame el dentista mañana a las 19" },
  { mode: "estudio", label: "Estudiar", text: "Armame un plan de estudio para el parcial" },
  { mode: "memoria", label: "Recordar", text: "¿Qué sabés de mí?" },
  { mode: "bienestar", label: "Bajar un cambio", text: "Hoy no doy más" },
  { mode: "vida", label: "Charlar", text: "Recomendame una serie para el finde" },
];

/** Las del modo en que se está, primero; el resto en su orden. */
export function suggestionsFor(mode: ModeId): ChatSuggestion[] {
  return [
    ...CHAT_SUGGESTIONS.filter((s) => s.mode === mode),
    ...CHAT_SUGGESTIONS.filter((s) => s.mode !== mode),
  ];
}
