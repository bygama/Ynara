import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refocus } from "./refocus";

const row = () => {
  const button = document.createElement("button");
  button.dataset.reminder = "r1@200";
  document.querySelector(".y-agenda-hilo")?.append(button);
  return button;
};
const first = () => document.querySelector("#first");

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<ol class="y-agenda-hilo"><button id="first" type="button">Primero</button></ol>';
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("refocus", () => {
  it("espera a la fila movida si tarda en dibujarse", () => {
    refocus("r1@200");
    vi.advanceTimersByTime(700);
    expect(document.activeElement).toBe(document.body);
    const moved = row();
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(moved);
  });

  it("si la fila no llega, sigue por la primera del hilo", () => {
    refocus("r1@200");
    vi.advanceTimersByTime(1400);
    expect(document.activeElement).toBe(first());
  });

  it("sin fila que esperar, va a la primera apenas sale la hoja", () => {
    refocus();
    vi.advanceTimersByTime(400);
    expect(document.activeElement).toBe(first());
  });

  it("no le saca el foco a lo que la persona tocó mientras tanto", () => {
    const other = document.createElement("input");
    document.body.append(other);
    refocus("r1@200");
    vi.advanceTimersByTime(500);
    other.focus();
    row();
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(other);
  });
});
