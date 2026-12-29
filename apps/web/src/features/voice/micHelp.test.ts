import { describe, expect, it } from "vitest";
import { micHelp } from "./micHelp";

const UA = {
  chrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
  firefoxAndroid: "Mozilla/5.0 (Android 15; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0",
  safariMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
  safariIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1",
  chromeIos:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1",
};

describe("micHelp", () => {
  it("cada navegador dice dónde está su permiso", () => {
    expect(micHelp(UA.chrome)).toMatch(/ícono a la izquierda de la dirección/);
    expect(micHelp(UA.firefox)).toMatch(/micrófono tachado/);
    expect(micHelp(UA.firefoxAndroid)).toMatch(/candado/);
    expect(micHelp(UA.safariMac)).toMatch(/menú Safari/);
    expect(micHelp(UA.safariIos)).toMatch(/ajustes del sitio/);
    expect(micHelp(UA.chromeIos)).toMatch(/entrá a Chrome/);
  });

  it("un iPad se presenta como Mac: lo dicen los toques", () => {
    expect(micHelp(UA.safariMac, 5)).toBe(micHelp(UA.safariIos));
  });

  it("como app instalada no hay barra de dirección", () => {
    expect(micHelp(UA.chrome, 0, true)).not.toMatch(/dirección/);
  });
});
