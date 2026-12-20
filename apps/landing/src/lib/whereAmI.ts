/** A qué altura de la ventana una parte pasa a ser «donde estás». */
const READING = 0.45;

/** En qué parte de la página estás ahora, de las que se le pasan por `id`. */
export function whereAmI(parts: readonly string[]) {
  const line = window.innerHeight * READING;
  return parts.findLast((id) => {
    const part = document.getElementById(id);
    return part !== null && part.getBoundingClientRect().top <= line;
  });
}
