/**
 * Las variantes de «Repetir»: la misma pregunta con una línea de instrucción
 * para el modelo. La línea viaja en el pedido (`requestText`) y no se ve en la
 * burbuja: no son palabras de la persona.
 *
 * Límite aceptado: el backend no tiene un campo para instrucciones, así que la
 * línea llega dentro de `text` y se guarda como el mensaje de la persona. El
 * modelo la ve en el historial y la consolidación de memoria puede aprender
 * de ella («prefiere respuestas cortas»). Lo mismo pasa con «Seguir» después
 * de detener (`continueAfterStopText`). El campo aparte está en
 * https://github.com/bygama/Ynara/issues/633.
 */
export const REPEAT_VARIANTS = {
  shorter: { label: "Más corta", instruction: "Respondé más corto: lo esencial, en pocas líneas." },
  longer: { label: "Más detallada", instruction: "Respondé con más detalle." },
} as const;

export type RepeatVariant = keyof typeof REPEAT_VARIANTS;

/** Lo que se le manda al modelo: la pregunta y, aparte, la instrucción. */
export function variantRequest(question: string, variant: RepeatVariant): string {
  return `${question}\n\n${REPEAT_VARIANTS[variant].instruction}`;
}
