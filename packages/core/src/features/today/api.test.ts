import { beforeEach, describe, expect, it, vi } from "vitest";

// El cliente HTTP de core, mockeado: se verifica el request armado, no la red.
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../api", async () => {
  const actual = await vi.importActual<typeof import("../../api")>("../../api");
  return { ...actual, api: { post, patch } };
});

const { createTask, patchTask, reorderTasks, withOrder } = await import("./api");

const ID = "00000000-0000-4000-8000-0000000000a1";
const TASK = {
  id: ID,
  title: "Comprar el regalo de Sofi",
  status: "pending",
  scheduled_at: null,
  duration_min: null,
  mode: "vida",
  priority: "alta",
};

beforeEach(() => {
  post.mockReset();
  patch.mockReset();
});

describe("createTask", () => {
  it("POST /v1/tasks con el body validado y devuelve el Task", async () => {
    post.mockResolvedValue(TASK);
    const task = await createTask({
      title: "Comprar el regalo de Sofi",
      mode: "vida",
      priority: "alta",
    });
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
      "/v1/tasks",
      { title: "Comprar el regalo de Sofi", mode: "vida", priority: "alta" },
    ]);
    expect(task.priority).toBe("alta");
  });

  it("no sale con un título vacío ni con claves de más (status arranca pending)", async () => {
    await expect(createTask({ title: "" })).rejects.toThrow();
    await expect(
      createTask({ title: "Algo", status: "done" } as unknown as Parameters<typeof createTask>[0]),
    ).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });

  it("rechaza una respuesta que no es un Task", async () => {
    post.mockResolvedValue({ created: true });
    await expect(createTask({ title: "Algo" })).rejects.toThrow();
  });
});

describe("reorderTasks", () => {
  const OTHER = "00000000-0000-4000-8000-0000000000a2";

  it("POST /v1/tasks/reorder con los ids en orden", async () => {
    post.mockResolvedValue("");
    await reorderTasks([OTHER, ID]);
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual(["/v1/tasks/reorder", { ids: [OTHER, ID] }]);
  });

  it("no sale vacío ni con repetidos", async () => {
    await expect(reorderTasks([])).rejects.toThrow();
    await expect(reorderTasks([ID, ID])).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
});

it("si se corta la conexión, un cambio y el orden se pueden repetir; un alta no", async () => {
  patch.mockResolvedValue(TASK);
  post.mockResolvedValue(TASK);
  await patchTask(ID, { status: "done" }, { keepalive: true });
  await reorderTasks([ID]);
  await createTask({ title: "Algo" }, { keepalive: true });
  expect(patch.mock.calls[0]?.[2]).toEqual({ keepalive: true, repeatable: expect.any(Function) });
  expect(post.mock.calls[0]?.[2]).toEqual({ repeatable: expect.any(Function) });
  expect(post.mock.calls[1]?.[2]).toEqual({ keepalive: true });
});

describe("withOrder", () => {
  const tasks = ["a", "b", "c", "d"].map((id) => ({ ...TASK, id })) as Parameters<
    typeof withOrder
  >[0];
  const order = (ids: string[]) =>
    withOrder(tasks, ids)
      .map((t) => t.id)
      .join("");

  it("la lista entera queda en el orden pedido", () => {
    expect(order(["d", "a", "c", "b"])).toBe("dacb");
  });

  it("una parte se reparte sus lugares y el resto no se mueve", () => {
    expect(order(["d", "b"])).toBe("adcb");
  });

  it("numera todos los pendientes, también los que no se movieron", () => {
    expect(withOrder(tasks, ["d", "b"]).map((t) => t.position)).toEqual([0, 1, 2, 3]);
  });

  it("una hecha no se mueve ni se numera, aunque venga en la lista", () => {
    const some = tasks.map((t) => (t.id === "b" ? { ...t, status: "done" as const } : t));
    expect(withOrder(some, ["d", "b", "a"]).map((t) => [t.id, t.position])).toEqual([
      ["d", 0],
      ["b", undefined],
      ["c", 1],
      ["a", 2],
    ]);
  });

  it("un id que ya no está no pierde ni repite ninguna", () => {
    expect([...order(["z", "c", "a"])].sort().join("")).toBe("abcd");
  });
});

describe("patchTask", () => {
  it("PATCH parcial a /v1/tasks/{id} con solo lo que cambia (null limpia)", async () => {
    patch.mockResolvedValue({ ...TASK, scheduled_at: null, mode: null });
    await patchTask(ID, { scheduled_at: null, mode: null });
    expect(patch.mock.calls[0]?.slice(0, 2)).toEqual([
      `/v1/tasks/${ID}`,
      { scheduled_at: null, mode: null },
    ]);
  });

  it("sigue sirviendo para el toggle de siempre ({ status })", async () => {
    patch.mockResolvedValue({ ...TASK, status: "done" });
    const task = await patchTask(ID, { status: "done" });
    expect(patch.mock.calls[0]?.slice(0, 2)).toEqual([`/v1/tasks/${ID}`, { status: "done" }]);
    expect(task.status).toBe("done");
  });

  it("un cambio sin ningún campo, o con claves de más, no sale", async () => {
    await expect(patchTask(ID, {})).rejects.toThrow();
    await expect(
      patchTask(ID, { duration_min: 30 } as unknown as Parameters<typeof patchTask>[1]),
    ).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
  });

  it("escapa el id en la ruta", async () => {
    patch.mockResolvedValue(TASK);
    await patchTask("a/b", { title: "x" }).catch(() => {});
    expect(patch.mock.calls[0]?.[0]).toBe("/v1/tasks/a%2Fb");
  });
});
