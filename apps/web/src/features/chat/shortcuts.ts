import { FEATURES } from "@/lib/features";

/**
 * Los atajos de teclado del chat, en una sola lista: lo que dibuja la hoja de
 * atajos y lo que contesta `useChatShortcuts`. Toda tecla de acá es real: la
 * atienden ese hook (las del chat), el campo de escritura (Enter, Shift+Enter,
 * ↑), la barra lateral de siempre (`useSidebarShortcuts`: buscar y colapsar) o la
 * paleta del diseño nuevo (buscar), que no tiene barra que ocultar.
 *
 * Las combinaciones nuevas van con Shift para no pisar las del navegador ni las
 * de la barra lateral (⌘K, ⌘\): Ctrl+Shift+X y Ctrl+Shift+F quedan libres en
 * Chrome y Edge (Ctrl+Shift+C, O y N son del navegador).
 */

/** Una tecla como se guarda: `mod` es ⌘ en Apple y Ctrl en el resto. */
export type Key = "mod" | "shift" | (string & {});

export type ShortcutEntry = {
  /** Qué hace, en palabras de la persona. */
  action: string;
  /** Cada combinación que lo hace; la primera es la que se nombra en la ayuda de su botón. */
  combos: readonly (readonly Key[])[];
};

/** Las que se nombran también en la ayuda de su botón. */
export const NEW_CHAT_COMBO: readonly Key[] = ["mod", "shift", "X"];
export const SHEET_COMBO: readonly Key[] = ["mod", "/"];
export const STOP_COMBO: readonly Key[] = ["Esc"];

export type ShortcutGroup = { title: string; shortcuts: readonly ShortcutEntry[] };

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: "Charla",
    shortcuts: [
      { action: "Charla nueva", combos: [NEW_CHAT_COMBO] },
      { action: "Ir al campo de escritura", combos: [["/"]] },
      { action: "Nueva línea", combos: [["shift", "Enter"]] },
      { action: "Editar la última pregunta", combos: [["↑"]] },
      { action: "Detener la respuesta", combos: [STOP_COMBO] },
      { action: "Copiar la última respuesta", combos: [["mod", "shift", "F"]] },
    ],
  },
  {
    title: "General",
    shortcuts: [
      { action: "Buscar", combos: [["mod", "K"]] },
      ...(FEATURES.newDesign
        ? []
        : [{ action: "Mostrar u ocultar la barra lateral", combos: [["mod", "\\"]] }]),
      { action: "Ver los atajos", combos: [SHEET_COMBO, ["?"]] },
    ],
  },
];

/** Cómo se dibuja cada tecla especial, según la plataforma. */
function cap(key: Key, apple: boolean): string {
  if (key === "mod") return apple ? "⌘" : "Ctrl";
  if (key === "shift") return apple ? "⇧" : "Shift";
  return key;
}

/** Las teclas de una combinación como se ven en la hoja. */
export function keyCaps(combo: readonly Key[], apple: boolean): string[] {
  return combo.map((key) => cap(key, apple));
}

const SPOKEN: Record<string, string> = {
  shift: "Mayúscula",
  Esc: "Escape",
  "/": "barra",
  "\\": "barra invertida",
  "?": "signo de pregunta",
  "↑": "flecha arriba",
};

/** Una combinación leída con nombre: «Control + Mayúscula + X». */
export function spokenKeys(combo: readonly Key[], apple: boolean): string {
  return combo
    .map((key) => (key === "mod" ? (apple ? "Comando" : "Control") : (SPOKEN[key] ?? key)))
    .join(" + ");
}

/** Lo que hace una tecla del chat. */
export type ChatShortcut = "focus" | "sheet" | "new" | "copy" | "stop";

/** Lo que hace falta saber de una pulsación (de un `KeyboardEvent` y de dónde cayó). */
export type KeyPress = {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  /** Se está componiendo un carácter (IME, tecla muerta): la tecla es de la composición. */
  composing: boolean;
  /** Cayó en un campo donde se escribe. */
  inField: boolean;
  /** Cayó dentro de una hoja, un diálogo o un menú, que atienden sus propias teclas. */
  inLayer: boolean;
};

/**
 * Qué atajo del chat es una pulsación, por `event.key`. El modificador es el
 * principal de la plataforma (⌘ en Apple, Ctrl en el resto), nunca con Alt
 * (AltGr es Ctrl+Alt). «/» y «?» solos, fuera de un campo; el modificador con
 * «/» (con o sin Shift: en español «/» sale con Shift+7) en cualquier lado.
 * Nada mientras se compone, al repetir ni dentro de una hoja o un menú.
 */
export function whichShortcut(press: KeyPress, apple: boolean): ChatShortcut | null {
  const { key, ctrlKey, shiftKey, altKey, metaKey } = press;
  if (press.composing || press.repeat || press.inLayer || altKey) return null;
  if (ctrlKey || metaKey) {
    const primary = apple ? metaKey && !ctrlKey : ctrlKey && !metaKey;
    if (!primary) return null;
    if (key === "/") return "sheet";
    if (!shiftKey) return null;
    const letter = key.toLowerCase();
    if (letter === "x") return "new";
    return letter === "f" ? "copy" : null;
  }
  if (key === "Escape") return shiftKey ? null : "stop";
  if (press.inField) return null;
  if (key === "/") return "focus";
  return key === "?" ? "sheet" : null;
}
