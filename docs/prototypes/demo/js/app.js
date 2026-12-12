// Puente entre módulos: main.js completa estas funciones al arrancar, así las
// vistas pueden navegar o abrir la voz sin importarse entre sí.
export const app = {
  rerender() {},
  go(hash) { location.hash = hash; },
  openVoice() {},
  openPalette() {},
  /** Pasa el logo de la cabecera a la variante del tema actual (sin repintar). */
  relogo() {},
  /** Deja un texto pendiente para que el chat lo envíe al abrirse. */
  pending: null,
  /** Huecos del marco de escritorio (≥ 1180 px; el rincón también desde 900 px).
      La vista los llena dentro de su función de render; lo que no llena vuelve al
      ejemplo neutro al cambiar de ruta. Ver «API compartida — segunda vuelta». */
  slots: {
    corner() {},
    stack() {},
    fan() {},
  },
};
