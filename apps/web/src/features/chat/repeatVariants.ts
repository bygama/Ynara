import type { ChatInstruction } from "@ynara/shared-schemas";

/**
 * Las variantes de «Repetir»: la misma pregunta, con una instrucción que viaja
 * aparte (`instruction` del pedido, #633). La clave es el valor del pedido; el
 * texto que lee el modelo lo arma el backend. No son palabras de la persona:
 * ni la burbuja ni el historial del backend las muestran.
 */
export const REPEAT_VARIANTS = {
  shorter: { label: "Más corta" },
  longer: { label: "Más detallada" },
} as const satisfies Partial<Record<ChatInstruction, { label: string }>>;

export type RepeatVariant = keyof typeof REPEAT_VARIANTS;
