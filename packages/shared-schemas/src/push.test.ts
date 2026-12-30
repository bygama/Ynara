import { describe, expect, it } from "vitest";
import {
  PushActionInSchema,
  PushConfigSchema,
  PushSubscriptionDeleteSchema,
  PushSubscriptionInSchema,
  PushTestOutSchema,
} from "./push";

const KEYS = { p256dh: "BNcR", auth: "tBHI" };

describe("PushConfigSchema", () => {
  it("acepta una clave o null (el servidor sin claves)", () => {
    expect(PushConfigSchema.parse({ public_key: "BEl6" })).toEqual({ public_key: "BEl6" });
    expect(PushConfigSchema.parse({ public_key: null })).toEqual({ public_key: null });
    expect(PushConfigSchema.safeParse({ public_key: "" }).success).toBe(false);
  });
});

describe("PushSubscriptionInSchema", () => {
  it("acepta el toJSON() de una suscripción y descarta expirationTime", () => {
    const body = {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      expirationTime: null,
      keys: KEYS,
    };
    expect(PushSubscriptionInSchema.parse(body)).toEqual({ endpoint: body.endpoint, keys: KEYS });
  });

  it("rechaza un endpoint que no es https, uno de más de 2048 o sin claves", () => {
    expect(
      PushSubscriptionInSchema.safeParse({ endpoint: "http://push.example/x", keys: KEYS }).success,
    ).toBe(false);
    const long = `https://push.example/${"x".repeat(2048)}`;
    expect(PushSubscriptionInSchema.safeParse({ endpoint: long, keys: KEYS }).success).toBe(false);
    expect(
      PushSubscriptionInSchema.safeParse({ endpoint: "https://push.example/x", keys: {} }).success,
    ).toBe(false);
  });
});

describe("PushSubscriptionDeleteSchema y PushTestOutSchema", () => {
  it("validan el endpoint y la cuenta de envíos", () => {
    expect(
      PushSubscriptionDeleteSchema.safeParse({ endpoint: "https://p.example/1" }).success,
    ).toBe(true);
    expect(PushTestOutSchema.parse({ sent: 0 })).toEqual({ sent: 0 });
    expect(PushTestOutSchema.safeParse({ sent: -1 }).success).toBe(false);
  });
});

describe("PushActionInSchema", () => {
  it("acepta «Hecho» y «En 10 minutos» con su token", () => {
    expect(PushActionInSchema.parse({ token: "t", action: "done" })).toEqual({
      token: "t",
      action: "done",
    });
    expect(PushActionInSchema.safeParse({ token: "t", action: "snooze" }).success).toBe(true);
  });

  it("rechaza otra acción o un token vacío", () => {
    expect(PushActionInSchema.safeParse({ token: "t", action: "borrar" }).success).toBe(false);
    expect(PushActionInSchema.safeParse({ token: "", action: "done" }).success).toBe(false);
    expect(PushActionInSchema.safeParse({ action: "done" }).success).toBe(false);
  });
});

describe("carácter nulo en la suscripción", () => {
  it("se rechaza en el endpoint y en las claves", () => {
    const endpoint = "https://push.example/x";
    const accepts = (body: object) => PushSubscriptionInSchema.safeParse(body).success;
    expect(accepts({ endpoint, keys: KEYS })).toBe(true);
    expect(accepts({ endpoint: `${endpoint}\0`, keys: KEYS })).toBe(false);
    expect(accepts({ endpoint, keys: { ...KEYS, p256dh: "BNcR\0" } })).toBe(false);
    expect(accepts({ endpoint, keys: { ...KEYS, auth: "tBHI\0" } })).toBe(false);
    expect(PushSubscriptionDeleteSchema.safeParse({ endpoint: `${endpoint}\0` }).success).toBe(
      false,
    );
  });
});
