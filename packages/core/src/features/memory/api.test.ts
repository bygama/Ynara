import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../api", async () => {
  const actual = await vi.importActual<typeof import("../../api")>("../../api");
  return { ...actual, api: { get } };
});

const { fetchMemoryRef } = await import("./api");
const { ApiError } = await import("../../api");

const SEMANTIC = {
  id: "00000000-0000-4000-8000-0000000000c1",
  user_id: "00000000-0000-4000-8000-000000000001",
  content: "Le gusta el café sin azúcar",
  importance: null,
  source_session_id: null,
  created_at: "2026-12-10T12:00:00Z",
  updated_at: "2026-12-10T12:00:00Z",
};

beforeEach(() => {
  get.mockReset();
});

describe("fetchMemoryRef", () => {
  it("pide GET /v1/memory/{layer}/{ref} y devuelve el ítem", async () => {
    get.mockResolvedValue(SEMANTIC);
    const result = await fetchMemoryRef("semantic", SEMANTIC.id);
    expect(get).toHaveBeenCalledWith(`/v1/memory/semantic/${SEMANTIC.id}`);
    expect(result.status).toBe("found");
  });

  it("un 404 es «ya no está», distinto de un error", async () => {
    get.mockRejectedValue(new ApiError(404, { error: "not_found" }));
    await expect(fetchMemoryRef("semantic", "x")).resolves.toEqual({ status: "gone" });
  });

  it("cualquier otro error se propaga", async () => {
    get.mockRejectedValue(new ApiError(500, { error: "boom" }));
    await expect(fetchMemoryRef("semantic", "x")).rejects.toBeInstanceOf(ApiError);
  });

  it("escapa la key de una costumbre en la ruta", async () => {
    get.mockRejectedValue(new ApiError(404, {}));
    await fetchMemoryRef("procedural", "tono/de voz");
    expect(get).toHaveBeenCalledWith("/v1/memory/procedural/tono%2Fde%20voz");
  });
});
