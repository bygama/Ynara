/**
 * iPhone, iPad o iPod. El iPad se presenta como una Mac: se lo distingue porque es
 * táctil y una Mac de verdad no.
 */
export function isIosDevice(userAgent: string, maxTouchPoints: number): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return userAgent.includes("Macintosh") && maxTouchPoints > 1;
}

/** La web ya está abierta como app instalada, en su propia ventana. */
export function isRunningInstalled(win: Window): boolean {
  if (win.matchMedia?.("(display-mode: standalone)").matches) return true;
  // Safari en iPhone no usa `display-mode`: avisa con esta propiedad propia.
  return (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
}
