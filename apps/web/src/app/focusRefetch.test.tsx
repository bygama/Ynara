import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  useQuery,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ newDesign: true }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

const { refetchOnReturn } = await import("./focusRefetch");

function Reader({ queryKey, queryFn }: { queryKey: QueryKey; queryFn: () => Promise<string> }) {
  const { data } = useQuery({ queryKey, queryFn });
  return <p>{data ?? "cargando"}</p>;
}

async function setup(queryKey: QueryKey, { staleTime = 0, extra = <span /> } = {}) {
  const client = new QueryClient();
  client.setDefaultOptions({
    queries: { staleTime, refetchOnWindowFocus: (query) => refetchOnReturn(client, query) },
  });
  const queryFn = vi.fn(async () => "listo");
  render(
    <QueryClientProvider client={client}>
      <Reader queryKey={queryKey} queryFn={queryFn} />
      {extra}
    </QueryClientProvider>,
  );
  await screen.findByText("listo");
  expect(queryFn).toHaveBeenCalledTimes(1);
  return { client, queryFn };
}

/** Se va a otra app y vuelve. */
async function comeBack() {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await Promise.resolve();
  });
}

afterEach(() => {
  flags.newDesign = true;
  focusManager.setFocused(undefined);
});

describe("al volver a la app", () => {
  it.each([
    [["today", "tasks"]],
    [["agenda", "events", { from: "a", to: "b" }]],
    [["reminders"]],
  ])("%j se vuelve a pedir", async (key) => {
    const { queryFn } = await setup(key);
    await comeBack();
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
  });

  it.each([
    [["memory", "search", "luz"]],
    [["profile", "me"]],
    [["billing", "me"]],
  ])("%j no", async (key) => {
    const { queryFn } = await setup(key);
    await comeBack();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("con el diseño de siempre, nada: como estaba", async () => {
    flags.newDesign = false;
    const { queryFn } = await setup(["today", "tasks"]);
    await comeBack();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("lo recién traído no se vuelve a pedir", async () => {
    const { queryFn } = await setup(["today", "tasks"], { staleTime: 30_000 });
    await comeBack();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("con un campo de texto en uso espera a la próxima vuelta", async () => {
    const { queryFn } = await setup(["today", "tasks"], {
      extra: <input aria-label="Título" />,
    });
    const field = screen.getByLabelText("Título");
    field.focus();
    await comeBack();
    expect(queryFn).toHaveBeenCalledTimes(1);

    field.blur();
    await comeBack();
    await waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
  });

  it("con una hoja abierta no se mueve lo de abajo", async () => {
    const { queryFn } = await setup(["agenda", "events"], { extra: <dialog open>Evento</dialog> });
    await comeBack();
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("con un guardado en curso no lo pisa", async () => {
    const { client, queryFn } = await setup(["today", "tasks"]);
    let finish = () => {};
    const saving = client
      .getMutationCache()
      .build(client, { mutationFn: () => new Promise<void>((resolve) => (finish = resolve)) })
      .execute(undefined);
    await waitFor(() => expect(client.isMutating()).toBe(1));
    await comeBack();
    expect(queryFn).toHaveBeenCalledTimes(1);
    finish();
    await saving;
  });
});
