/**
 * Cómo volver a permitir el micrófono, según el navegador: cada uno lo guarda en
 * otro lado y no hay un enlace que lleve ahí. `standalone`: Ynara abierta como app,
 * sin barra de dirección. `touchPoints` distingue un iPad, que se presenta como Mac.
 */
export function micHelp(userAgent: string, touchPoints = 0, standalone = false): string {
  if (standalone) return "Permitile el micrófono a Ynara en los ajustes del dispositivo.";
  const ios =
    /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  if (ios) {
    // Fuera de Safari, el permiso es del navegador entero y está en los ajustes del sistema.
    const other = /CriOS/.test(userAgent)
      ? "Chrome"
      : /FxiOS/.test(userAgent)
        ? "Firefox"
        : /EdgiOS/.test(userAgent)
          ? "Edge"
          : null;
    return other
      ? `En los Ajustes del dispositivo, entrá a ${other} y prendé el micrófono.`
      : "Tocá el botón al lado de la dirección, entrá a los ajustes del sitio y permití el micrófono.";
  }
  if (/Firefox/.test(userAgent)) {
    return /Android/.test(userAgent)
      ? "Tocá el candado al lado de la dirección y permití el micrófono."
      : "Tocá el micrófono tachado al lado de la dirección y sacá el bloqueo.";
  }
  if (/Safari/.test(userAgent) && !/Chrome|Chromium|Edg|Android/.test(userAgent)) {
    return "En el menú Safari, abrí los ajustes de este sitio y permití el micrófono.";
  }
  return "Tocá el ícono a la izquierda de la dirección y permití el micrófono.";
}
