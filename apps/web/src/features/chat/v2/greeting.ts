import type { ModeId } from "@/components/ui/modes";

/**
 * El saludo de Ynara la primera vez que se abre el Chat. Es texto fijo armado en
 * el front con lo que la persona eligió en la bienvenida: no pasa por un modelo
 * (regla #4b), no se guarda como turno ni viaja al backend.
 */

/** Lo que eligió en la bienvenida, dicho como lo diría Ynara («Para …»). */
const WANTS: Record<ModeId, string> = {
  productividad: "ordenar tu día",
  estudio: "estudiar",
  bienestar: "bajar un cambio",
  vida: "charlar de lo cotidiano",
  memoria: "recordar tus cosas",
};

const OR = new Intl.ListFormat("es", { type: "disjunction" });

/**
 * La bajada del saludo: por dónde arrancar, con lo que eligió en la bienvenida (uno
 * o dos modos). Sin modos o con tres o más, sin la lista: la frase queda corta. No
 * es una pregunta de sí o no: el saludo no es un turno, y un «dale» llegaría sin
 * contexto.
 */
export function greetingText(modes: readonly ModeId[]): string {
  const known = [...new Set(modes)].filter((m) => m in WANTS);
  const rest = "arrancá por acá o escribime lo que quieras.";
  if (known.length === 0 || known.length > 2) return `A${rest.slice(1)}`;
  return `Para ${OR.format(known.map((m) => WANTS[m]))}, ${rest}`;
}
