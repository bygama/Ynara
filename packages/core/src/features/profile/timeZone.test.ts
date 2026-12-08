import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mockeamos el cliente HTTP de core: el test verifica cuándo sale el PATCH y con qué,
// no la red.
const patch = vi.fn();
vi.mock("../../api", () => ({ api: { patch } }));

const { deviceTimeZone, syncTimeZone } = await import("./timeZone");

const AR = "America/Argentina/Buenos_Aires";

function stubDeviceTimeZone(timeZone: string | undefined) {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    timeZone,
  } as Intl.ResolvedDateTimeFormatOptions);
}

beforeEach(() => {
  patch.mockReset();
  patch.mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("syncTimeZone", () => {
  it("manda el huso del dispositivo cuando difiere del perfil, con el token explícito", async () => {
    stubDeviceTimeZone(AR);

    await syncTimeZone({ time_zone: "UTC" }, "t1");

    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith(
      "/v1/users/me",
      { time_zone: AR },
      { headers: { Authorization: "Bearer t1" } },
    );
  });

  it("no manda nada si el perfil ya tiene el huso del dispositivo", async () => {
    stubDeviceTimeZone(AR);

    await syncTimeZone({ time_zone: AR }, "t1");

    expect(patch).not.toHaveBeenCalled();
  });

  it("un navegador que esconde el huso (UTC) no pisa uno real", async () => {
    stubDeviceTimeZone("UTC");
    await syncTimeZone({ time_zone: AR }, "t1");
    stubDeviceTimeZone("Etc/UTC");
    await syncTimeZone({ time_zone: AR }, "t1");

    expect(patch).not.toHaveBeenCalled();
  });

  it("no manda nada si el runtime no resuelve un huso", async () => {
    stubDeviceTimeZone(undefined);

    await syncTimeZone({ time_zone: "UTC" }, "t1");

    expect(patch).not.toHaveBeenCalled();
  });

  it("un PATCH que falla no rechaza", async () => {
    stubDeviceTimeZone(AR);
    patch.mockRejectedValue(new Error("red caída"));

    await expect(syncTimeZone({ time_zone: "UTC" }, "t1")).resolves.toBeUndefined();
  });
});

describe("deviceTimeZone", () => {
  it("devuelve null si Intl tira", () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(() => {
      throw new RangeError("sin datos de husos");
    });

    expect(deviceTimeZone()).toBeNull();
  });
});
