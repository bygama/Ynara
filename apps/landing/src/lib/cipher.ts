/**
 * Un texto «cifrado»: cada letra está tapada por otra que no dice nada. Se descifra de a
 * poco, desde la punta que se elija, y se puede volver a tapar.
 */

// Con qué se tapa cada letra: con una que mide casi lo mismo de ancho (en la Space Grotesk),
// así no se pisan entre ellas.
const COVERS = [
  [" .,ijlíI", "ijlI"],
  ["rft", "rft/"],
  ["mwMW", "mwMW"],
  ["bdgpqABCDGHNOQRUX", "bdgpqABCDGHNOQRUX04"],
] as const;
const USUAL = "acehknosuvxyzEFJKLPSTVYZ2356789+";

/** Con qué se escribe algo ya cifrado: sin las letras finitas, que no parecen un código. */
const CODE = "acehknosuvxyzEFJKLPSTVYZbdgpqABCDGHNQRUX23456789+/";

/**
 * Un texto ya cifrado, del mismo largo que el original. Con el mismo `seed` sale siempre
 * igual, así el servidor y el navegador dibujan lo mismo.
 */
export function coded(text: string, seed = 1) {
  let state = seed * 7919;
  return Array.from(text, () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 2654435769) | 0;
    return CODE.charAt((state >>> 8) % CODE.length);
  }).join("");
}

/** Cuántas letras se mueven a la vez en el borde, y cada cuántos milisegundos cambian. */
const EDGE = 7;
const SHUFFLE = 45;

export function cipher(el: HTMLElement, from: "start" | "end") {
  const text = el.textContent ?? "";
  const chars = Array.from(text.trimEnd());
  const letters = chars.map((char, i) => {
    const node = document.createElement("i");
    node.textContent = char;
    const covers = COVERS.find(([group]) => group.includes(char))?.[1] ?? USUAL;
    const turn = (from === "start" ? i : chars.length - 1 - i) + Math.random() * EDGE;
    return { node, covers, turn, open: false };
  });
  const cover = ({ node, covers }: (typeof letters)[number]) => {
    node.dataset.code = covers[Math.floor(Math.random() * covers.length)];
  };
  letters.forEach(cover);

  const shell = document.createElement("span");
  shell.className = "cipher";
  shell.setAttribute("aria-hidden", "true");
  shell.append(...letters.map((letter) => letter.node));
  el.replaceChildren(shell, " ");

  const all = chars.length + EDGE;
  // una frase larga no tarda el doble que una corta
  const pace = 12 + 320 / chars.length;
  let at = 0;
  let goal = 0;
  let frame = 0;
  let before = 0;
  let shuffled = 0;

  const step = (now: number) => {
    const moved = Math.min(now - before, 50) / pace;
    before = now;
    at = goal > at ? Math.min(goal, at + moved) : Math.max(goal, at - moved);
    const shuffle = now - shuffled > SHUFFLE;
    if (shuffle) shuffled = now;
    for (const letter of letters) {
      const open = letter.turn < at;
      if (open && !letter.open) delete letter.node.dataset.code;
      else if (!open && (letter.open || (shuffle && letter.turn < at + EDGE))) cover(letter);
      letter.open = open;
    }
    frame = at === goal ? 0 : requestAnimationFrame(step);
  };
  const go = (to: number) => {
    goal = to;
    if (frame || at === goal) return;
    before = performance.now();
    frame = requestAnimationFrame(step);
  };

  return {
    open: () => go(all),
    close: () => go(0),
    /** Deja el texto como estaba. */
    undo: () => {
      cancelAnimationFrame(frame);
      el.textContent = text;
    },
  };
}
