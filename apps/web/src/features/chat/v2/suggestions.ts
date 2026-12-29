import type { ModeId } from "@/components/ui/modes";

/**
 * Sugerencias del inicio del chat en el diseño nuevo (demo `data.js → PROMPTS`):
 * cada una lleva su modo, que se ve en la fila y es con el que sale (un pedido de
 * agenda va a Productividad aunque la persona venga de Estudio). Solo piden lo que
 * Ynara hace hoy: los modos de charla (estudio, bienestar, vida) no agendan.
 *
 * `writes`: hace algo de verdad (agenda). Tocarla completa el campo en vez de mandarla:
 * un ejemplo no crea un evento sin que la persona lo lea y lo mande.
 */
export type ChatSuggestion = { mode: ModeId; label: string; text: string; writes?: true };

export const CHAT_SUGGESTIONS: readonly ChatSuggestion[] = [
  { mode: "productividad", label: "Organizar", text: "¿Cómo viene mi día?" },
  {
    mode: "productividad",
    label: "Agendar",
    text: "Agendame el dentista mañana a las 19",
    writes: true,
  },
  { mode: "estudio", label: "Estudiar", text: "Armame un plan de estudio para el parcial" },
  { mode: "memoria", label: "Recordar", text: "¿Qué sabés de mí?" },
  { mode: "bienestar", label: "Bajar un cambio", text: "Hoy no doy más" },
  { mode: "vida", label: "Charlar", text: "Recomendame una serie para el finde" },
];

/**
 * Las de esos modos primero (en el orden de los modos: el del modo en que se está,
 * o los que eligió en la bienvenida); el resto en su orden.
 */
export function suggestionsFor(modes: ModeId | readonly ModeId[]): ChatSuggestion[] {
  const first = typeof modes === "string" ? [modes] : modes;
  return [
    ...first.flatMap((m) => CHAT_SUGGESTIONS.filter((s) => s.mode === m)),
    ...CHAT_SUGGESTIONS.filter((s) => !first.includes(s.mode)),
  ];
}
