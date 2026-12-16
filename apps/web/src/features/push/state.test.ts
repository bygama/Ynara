import { describe, expect, it } from "vitest";
import { base64UrlToBytes } from "./base64url";
import { type DeviceSnapshot, resolvePushState } from "./state";

const KEY = "AQIDBA";
const OTHER = "BQYHCA";
const ok = <T>(data: T) => ({ data, isError: false });
const pending = { data: undefined, isError: false };
const failed = { data: undefined, isError: true };

const device = (over: Partial<DeviceSnapshot> = {}): DeviceSnapshot => ({
  support: "supported",
  permission: "default",
  endpoint: null,
  serverKey: null,
  ...over,
});
const subscribed = (key = KEY) =>
  device({
    permission: "granted",
    endpoint: "https://push.example/1",
    serverKey: base64UrlToBytes(key).buffer,
  });

describe("resolvePushState", () => {
  it("mientras lee el dispositivo o la config, carga", () => {
    expect(resolvePushState(pending, pending)).toBe("loading");
    expect(resolvePushState(ok(device()), pending)).toBe("loading");
  });

  it("lo que el navegador no puede va antes que el servidor", () => {
    expect(resolvePushState(ok(device({ support: "unsupported" })), failed)).toBe("unsupported");
    expect(resolvePushState(ok(device({ support: "ios-install" })), pending)).toBe("ios-install");
  });

  it("un error del dispositivo o de la config es error", () => {
    expect(resolvePushState(failed, ok({ public_key: KEY }))).toBe("error");
    expect(resolvePushState(ok(device()), failed)).toBe("error");
  });

  it("sin claves en el servidor no hay avisos, aunque haya permiso", () => {
    expect(resolvePushState(ok(subscribed()), ok({ public_key: null }))).toBe("unavailable");
  });

  it("con el permiso denegado, denied", () => {
    expect(resolvePushState(ok(device({ permission: "denied" })), ok({ public_key: KEY }))).toBe(
      "denied",
    );
  });

  it("prendido solo con suscripción, permiso y la misma clave", () => {
    const config = ok({ public_key: KEY });
    expect(resolvePushState(ok(subscribed()), config)).toBe("on");
    expect(resolvePushState(ok(subscribed(OTHER)), config)).toBe("off");
    expect(resolvePushState(ok(device({ permission: "granted" })), config)).toBe("off");
    expect(resolvePushState(ok(device()), config)).toBe("off");
  });

  it("si el navegador no expone la clave de la suscripción, vale como la misma", () => {
    const d = { ...subscribed(), serverKey: null };
    expect(resolvePushState(ok(d), ok({ public_key: KEY }))).toBe("on");
  });
});
