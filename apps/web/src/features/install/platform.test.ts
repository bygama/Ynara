import { describe, expect, it } from "vitest";
import { isIosDevice, isRunningInstalled } from "./platform";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

describe("isIosDevice", () => {
  it("reconoce un iPhone", () => {
    expect(isIosDevice(IPHONE, 5)).toBe(true);
  });

  it("reconoce un iPad, que se presenta como una Mac pero es táctil", () => {
    expect(isIosDevice(MAC, 5)).toBe(true);
  });

  it("no confunde una Mac de verdad, ni Android, ni Windows", () => {
    expect(isIosDevice(MAC, 0)).toBe(false);
    expect(isIosDevice(ANDROID, 5)).toBe(false);
    expect(isIosDevice(WINDOWS, 0)).toBe(false);
  });
});

describe("isRunningInstalled", () => {
  function fakeWindow(options: { standaloneMedia?: boolean; iosStandalone?: boolean }): Window {
    return {
      matchMedia: (query: string) => ({
        matches: query === "(display-mode: standalone)" && options.standaloneMedia === true,
      }),
      navigator: { standalone: options.iosStandalone },
    } as unknown as Window;
  }

  it("la ve instalada cuando corre en su propia ventana", () => {
    expect(isRunningInstalled(fakeWindow({ standaloneMedia: true }))).toBe(true);
  });

  it("la ve instalada en iPhone, que avisa a su manera", () => {
    expect(isRunningInstalled(fakeWindow({ iosStandalone: true }))).toBe(true);
  });

  it("en una pestaña común no está instalada", () => {
    expect(isRunningInstalled(fakeWindow({}))).toBe(false);
  });

  it("no se rompe si el navegador no tiene matchMedia", () => {
    expect(isRunningInstalled({ navigator: {} } as unknown as Window)).toBe(false);
  });
});
