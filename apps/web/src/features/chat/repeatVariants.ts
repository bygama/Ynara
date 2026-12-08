/**
 * Las variantes de «Repetir»: la misma pregunta con una línea de instrucción
 * para el modelo. La línea viaja en el pedido (`requestText`) y no se ve en la
 * burbuja: no son palabras de la persona.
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
