import type { ModeId } from "@/components/ui/modes";

/**
 * Arranques del chat vacío: una línea según el momento del día y dos pedidos
 * para tocar, según el modo y el momento (dos y no tres: el vacío ya llega a
 * cinco bloques). La hora se lee al montar la pantalla, nunca con un reloj: un
 * chip no cambia solo al mediodía.
 *
 * Solo piden lo que el producto hace seguro: nada de avisos ni notificaciones (el
 * aviso llega solo si el dispositivo está suscripto, y el arranque no lo sabe), ni
 * promesas sobre la memoria. Los modos
 * `conversacional` (estudio, bienestar, vida) no llaman tools: sus arranques
 * son de charla, no de agenda.
 */
export type DayPart = "manana" | "tarde" | "noche";

/** De 5 a 12 es mañana, de 12 a 20 tarde y el resto noche (la madrugada también). */
export function dayPart(now: Date): DayPart {
  const h = now.getHours();
  if (h >= 5 && h < 12) return "manana";
  if (h >= 12 && h < 20) return "tarde";
  return "noche";
}

const LINE: Record<DayPart, string> = {
  manana: "¿Por dónde arrancamos?",
  tarde: "¿En qué andás?",
  noche: "¿Cerramos el día?",
};

const STARTERS: Record<ModeId, Record<DayPart, [string, string]>> = {
  productividad: {
    manana: ["Ayudame a ordenar el día", "¿Qué tengo agendado hoy?"],
    tarde: ["¿Qué me queda pendiente?", "¿Qué tengo mañana?"],
    noche: ["Ayudame a planear mañana", "¿Qué quedó pendiente hoy?"],
  },
  estudio: {
    manana: ["Armame un plan de estudio para hoy", "Explicame algo que no me cierra"],
    tarde: ["Tomame preguntas de repaso", "Ayudame a resumir un texto"],
    noche: ["Repasemos lo que estudié hoy", "Tomame preguntas de repaso"],
  },
  bienestar: {
    manana: ["Quiero arrancar el día más tranquilo", "Necesito ordenar la cabeza"],
    tarde: ["Estoy con mucho encima", "Necesito ordenar la cabeza"],
    noche: ["Quiero contarte cómo me fue", "Me cuesta desconectar"],
  },
  vida: {
    manana: ["Ayudame a planear el finde", "Recomendame un podcast para hoy"],
    tarde: ["¿Qué cocino esta noche?", "Ayudame a planear el finde"],
    noche: ["Recomendame una serie para hoy", "¿Qué cocino esta noche?"],
  },
  memoria: {
    manana: ["¿Qué sabés de mí?", "¿De qué hablamos la última vez?"],
    tarde: ["¿Qué sabés de mí?", "¿De qué hablamos la última vez?"],
    noche: ["Quiero guardar algo de hoy", "¿Qué sabés de mí?"],
  },
};

export function startersFor(mode: ModeId, now: Date): { line: string; starters: string[] } {
  const part = dayPart(now);
  return { line: LINE[part], starters: STARTERS[mode][part] };
}
