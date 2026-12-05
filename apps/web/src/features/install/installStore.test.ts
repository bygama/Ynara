import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type InstallPromptEvent,
  promptInstall,
  selectInstallMode,
  useInstallStore,
  watchInstall,
} from "./installStore";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
// El iPad se presenta igual que una Mac: lo que lo delata es la pantalla táctil.
const MAC_OR_IPAD =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

/** Una ventana de mentira: solo lo que `watchInstall` le pide al navegador. */
function fakeWindow(
  options: { userAgent?: string; maxTouchPoints?: number; standalone?: boolean } = {},
): Window {
  return Object.assign(new EventTarget(), {
    navigator: {
      userAgent: options.userAgent ?? ANDROID,
      maxTouchPoints: options.maxTouchPoints ?? 5,
    },
    matchMedia: () => ({ matches: options.standalone === true }),
  }) as unknown as Window;
}

/** El aviso «se puede instalar» del navegador, con la respuesta que va a dar la persona. */
function installPrompt(outcome: "accepted" | "dismissed" = "accepted") {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  }) as InstallPromptEvent;
  return { event, prompt };
}

const mode = () => selectInstallMode(useInstallStore.getState());

describe("instalar Ynara desde la web", () => {
  let stop: () => void = () => {};

  beforeEach(() => {
    useInstallStore.setState(useInstallStore.getInitialState());
  });

  afterEach(() => {
    stop();
  });

  it("no ofrece nada hasta que el navegador avisa que se puede instalar", () => {
    stop = watchInstall(fakeWindow());

    expect(mode()).toBe("none");
  });

  it("guarda el aviso del navegador y frena su cartel automático", () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    const { event } = installPrompt();

    win.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(mode()).toBe("prompt");
  });

  it("al instalar abre el cartel del navegador y descarta el aviso usado", async () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    const { event, prompt } = installPrompt("accepted");
    win.dispatchEvent(event);

    await expect(promptInstall()).resolves.toBe(true);

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(mode()).toBe("none");
  });

  it("si la persona descarta el cartel, no cuenta como instalada", async () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    win.dispatchEvent(installPrompt("dismissed").event);

    await expect(promptInstall()).resolves.toBe(false);

    expect(useInstallStore.getState().installed).toBe(false);
  });

  it("no pisa el aviso nuevo que manda el navegador después de un descarte", async () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    const first = installPrompt("dismissed");
    const second = installPrompt();
    // El aviso nuevo llega mientras el cartel del primero sigue abierto.
    first.prompt.mockImplementation(async () => {
      win.dispatchEvent(second.event);
    });
    win.dispatchEvent(first.event);

    await promptInstall();

    expect(useInstallStore.getState().promptEvent).toBe(second.event);
    expect(mode()).toBe("prompt");
  });

  it("un doble toque no abre el cartel dos veces", async () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    const { event, prompt } = installPrompt();
    win.dispatchEvent(event);

    await Promise.all([promptInstall(), promptInstall()]);

    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("si el navegador se niega a abrir el cartel, no explota", async () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    const { event, prompt } = installPrompt();
    prompt.mockRejectedValue(new Error("el aviso ya se usó"));
    win.dispatchEvent(event);

    await expect(promptInstall()).resolves.toBe(false);
  });

  it("sin aviso guardado no hace nada", async () => {
    stop = watchInstall(fakeWindow());

    await expect(promptInstall()).resolves.toBe(false);
  });

  it("deja de ofrecerlo cuando la web quedó instalada", () => {
    const win = fakeWindow();
    stop = watchInstall(win);
    win.dispatchEvent(installPrompt().event);

    win.dispatchEvent(new Event("appinstalled"));

    expect(mode()).toBe("none");
  });

  it("en iPhone ofrece los pasos a mano", () => {
    stop = watchInstall(fakeWindow({ userAgent: IPHONE }));

    expect(mode()).toBe("ios");
  });

  it("en iPad también, aunque se presente como una Mac", () => {
    stop = watchInstall(fakeWindow({ userAgent: MAC_OR_IPAD, maxTouchPoints: 5 }));

    expect(mode()).toBe("ios");
  });

  it("en una Mac de verdad no ofrece los pasos de iPhone", () => {
    stop = watchInstall(fakeWindow({ userAgent: MAC_OR_IPAD, maxTouchPoints: 0 }));

    expect(mode()).toBe("none");
  });

  it("no ofrece nada si ya corre instalada", () => {
    stop = watchInstall(fakeWindow({ userAgent: IPHONE, standalone: true }));

    expect(mode()).toBe("none");
  });

  it("deja de escuchar al navegador cuando se lo piden", () => {
    const win = fakeWindow();
    watchInstall(win)();

    win.dispatchEvent(installPrompt().event);

    expect(mode()).toBe("none");
  });
});
