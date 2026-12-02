import type { ModeId } from "@/components/ui/modes";
import { shouldEnableMocks } from "@/lib/env";

/** Una acción que el usuario puede tomar desde la tarjeta de anticipación. */
export type AnticipationAction = {
  label: string;
  /** Si `true`, se renderiza con fondo sólido teñido por el modo. */
  primary?: boolean;
  /**
   * Pedido que se carga en el chat al aceptar. Ynara no hace nada sola desde la
   * tarjeta: aceptar es pedírselo en la conversación. Sin `prompt`, la acción
   * descarta el aviso.
   */
  prompt?: string;
};

/** Anticipación proactiva de Ynara: algo que se adelanta a la necesidad. */
export type Anticipation = {
  id: string;
  /** Tipo mostrado en el badge (ej. "Anticipación", "Recordatorio"). */
  kind: string;
  /** Hora o referencia temporal (ej. "10:30", "en 15 min"). */
  time: string;
  /** Texto principal del aviso, en español rioplatense. */
  text: string;
  /** Modo que tiñe la card. */
  mode: ModeId;
  actions: AnticipationAction[];
};

/**
 * Anticipaciones canned para el mock de Hoy y Avisos. **No hay endpoint backend
 * de avisos todavía**, así que solo existen con los mocks prendidos: el gate es
 * `shouldEnableMocks` (mismo criterio que el resto de los datos fake del front).
 * Con mocks apagados (backend real / producción) devuelve `[]` y la cascada de
 * UI queda vacía — los consumidores ya gatean por `length > 0` y los empty-states
 * honestos toman el relevo. Cuando exista el endpoint real se reemplaza esta
 * fuente y la UI queda intacta.
 *
 * Los textos proponen, no afirman: ninguno dice que Ynara ya hizo algo.
 */
export function buildAnticipations(): Anticipation[] {
  if (!shouldEnableMocks) return [];
  return [
    {
      id: "ant-foco-001",
      kind: "Anticipación",
      time: "10:30",
      text: "Tenés 90 min libres antes de la reunión. ¿Bloqueo un tiempo de foco para la propuesta?",
      mode: "productividad",
      actions: [
        {
          label: "Sí, bloquealo",
          primary: true,
          prompt: "Bloqueame 90 minutos de foco para la propuesta, antes de la reunión.",
        },
        { label: "Ahora no" },
      ],
    },
    {
      id: "ant-pausa-001",
      kind: "Recordatorio",
      time: "12:00",
      text: "Llevás más de 2 horas en pantalla. ¿Te armo una pausa corta para mantener el ritmo?",
      mode: "bienestar",
      actions: [
        {
          label: "Sí, armala",
          primary: true,
          prompt: "Armame una pausa corta: llevo más de dos horas en pantalla.",
        },
        { label: "Ignorar" },
      ],
    },
    {
      id: "ant-estudio-001",
      kind: "Sugerencia",
      time: "15:00",
      text: "Tu sesión de estudio de hoy todavía no arrancó. ¿Querés que te arme un plan de 45 minutos?",
      mode: "estudio",
      actions: [
        {
          label: "Armalo",
          primary: true,
          prompt: "Armame un plan de estudio de 45 minutos para hoy.",
        },
        { label: "Más tarde" },
      ],
    },
    {
      id: "ant-vida-001",
      kind: "Anticipación",
      time: "18:30",
      text: "La semana estuvo intensa. ¿Te reservo un espacio para desconectarte un rato antes de la noche?",
      mode: "vida",
      actions: [
        {
          label: "Sí, reservalo",
          primary: true,
          prompt: "Reservame un rato para desconectarme antes de la noche.",
        },
        { label: "Seguir trabajando" },
      ],
    },
  ];
}
