/** Cuánto espera, como mucho, a que se cierren las hojas. */
const WAIT_MS = 1500;

/**
 * Corre `run` cuando ya no queda ninguna hoja ni modal abierto (al cerrarse devuelven el
 * foco: mover el foco antes no sirve). Devuelve cómo cancelarlo.
 */
export function afterDialogs(run: () => void): () => void {
  const started = Date.now();
  const timer = window.setInterval(() => {
    if (document.querySelector("dialog[open]") && Date.now() - started < WAIT_MS) return;
    window.clearInterval(timer);
    run();
  }, 50);
  return () => window.clearInterval(timer);
}
