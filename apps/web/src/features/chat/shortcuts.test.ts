import { describe, expect, it } from "vitest";
import { type KeyPress, keyCaps, spokenKeys, whichShortcut } from "./shortcuts";

const press = (over: Partial<KeyPress>): KeyPress => ({
  key: "",
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  repeat: false,
  composing: false,
  inField: false,
  inLayer: false,
  ...over,
});

describe("atajos del chat", () => {
  it("«/» fuera de un campo lleva al campo de escritura; adentro escribe", () => {
    expect(whichShortcut(press({ key: "/" }), false)).toBe("focus");
    expect(whichShortcut(press({ key: "/", inField: true }), false)).toBeNull();
  });

  it("«?» fuera de un campo, o el modificador con «/», abren los atajos", () => {
    expect(whichShortcut(press({ key: "?", shiftKey: true }), false)).toBe("sheet");
    expect(whichShortcut(press({ key: "?", inField: true }), false)).toBeNull();
    expect(whichShortcut(press({ key: "/", ctrlKey: true, inField: true }), false)).toBe("sheet");
    // En los teclados en español «/» sale con Shift.
    expect(whichShortcut(press({ key: "/", ctrlKey: true, shiftKey: true }), false)).toBe("sheet");
  });

  it("el modificador es ⌘ en Apple y Ctrl en el resto", () => {
    expect(whichShortcut(press({ key: "/", metaKey: true }), true)).toBe("sheet");
    expect(whichShortcut(press({ key: "/", ctrlKey: true }), true)).toBeNull();
    expect(whichShortcut(press({ key: "/", metaKey: true }), false)).toBeNull();
  });

  it("modificador + Shift + X es una conversación nueva; + F copia la última respuesta", () => {
    expect(whichShortcut(press({ key: "X", ctrlKey: true, shiftKey: true }), false)).toBe("new");
    expect(whichShortcut(press({ key: "x", metaKey: true, shiftKey: true }), true)).toBe("new");
    expect(
      whichShortcut(press({ key: "F", ctrlKey: true, shiftKey: true, inField: true }), false),
    ).toBe("copy");
    // Sin Shift son del navegador (Ctrl+X corta, Ctrl+F busca).
    expect(whichShortcut(press({ key: "x", ctrlKey: true }), false)).toBeNull();
    expect(whichShortcut(press({ key: "f", ctrlKey: true }), false)).toBeNull();
  });

  it("Escape solo, en cualquier lado, es detener", () => {
    expect(whichShortcut(press({ key: "Escape" }), false)).toBe("stop");
    expect(whichShortcut(press({ key: "Escape", inField: true }), false)).toBe("stop");
    expect(whichShortcut(press({ key: "Escape", shiftKey: true }), false)).toBeNull();
  });

  it("nada mientras se compone, al repetir, con Alt (AltGr) ni dentro de una hoja o un menú", () => {
    expect(whichShortcut(press({ key: "/", composing: true }), false)).toBeNull();
    expect(whichShortcut(press({ key: "/", repeat: true }), false)).toBeNull();
    expect(whichShortcut(press({ key: "/", ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(whichShortcut(press({ key: "Escape", inLayer: true }), false)).toBeNull();
  });

  it("las teclas se dibujan según la plataforma y se leen con nombre", () => {
    expect(keyCaps(["mod", "shift", "X"], true)).toEqual(["⌘", "⇧", "X"]);
    expect(keyCaps(["mod", "shift", "X"], false)).toEqual(["Ctrl", "Shift", "X"]);
    expect(spokenKeys(["mod", "shift", "X"], true)).toBe("Comando + Mayúscula + X");
    expect(spokenKeys(["mod", "/"], false)).toBe("Control + barra");
  });
});
