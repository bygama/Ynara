import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
vi.mock("../../api", () => ({ api: { get, post, delete: del } }));

const { deletePushSubscription, fetchPushConfig, savePushSubscription, sendTestPush } =
  await import("./api");

const SUB = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  expirationTime: null,
  keys: { p256dh: "BNcR", auth: "tBHI" },
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  del.mockReset();
});

describe("push", () => {
  it("lee la clave pública, o null si el servidor no tiene", async () => {
    get.mockResolvedValueOnce({ public_key: "BEl6" }).mockResolvedValueOnce({ public_key: null });
    expect(await fetchPushConfig()).toEqual({ public_key: "BEl6" });
    expect(await fetchPushConfig()).toEqual({ public_key: null });
    expect(get).toHaveBeenCalledWith("/v1/push/config");
  });

  it("manda la suscripción sin expirationTime", async () => {
    post.mockResolvedValue("");
    await savePushSubscription(SUB);
    expect(post).toHaveBeenCalledWith("/v1/push/subscriptions", {
      endpoint: SUB.endpoint,
      keys: SUB.keys,
    });
  });

  it("no manda un endpoint que no es https", async () => {
    await expect(
      savePushSubscription({ ...SUB, endpoint: "http://push.example/x" }),
    ).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });

  it("borra por endpoint, con el token explícito si viene", async () => {
    del.mockResolvedValue("");
    await deletePushSubscription(SUB.endpoint);
    expect(del).toHaveBeenLastCalledWith("/v1/push/subscriptions", {
      body: { endpoint: SUB.endpoint },
    });
    await deletePushSubscription(SUB.endpoint, "tok");
    expect(del).toHaveBeenLastCalledWith("/v1/push/subscriptions", {
      body: { endpoint: SUB.endpoint },
      headers: { Authorization: "Bearer tok" },
    });
  });

  it("la prueba devuelve a cuántos salió", async () => {
    post.mockResolvedValue({ sent: 2 });
    expect(await sendTestPush()).toEqual({ sent: 2 });
    expect(post).toHaveBeenCalledWith("/v1/push/test");
  });
});
