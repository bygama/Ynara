import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moatFixture } from "@/fixtures/moat";
import { systemFixture } from "@/fixtures/system";
import { usageFixture } from "@/fixtures/usage";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { HomeView } from "./HomeView";

const NOW = new Date();

/** Una sola IA que contestó bien recién: nada para mirar. */
function healthy(last_ok_at: string | null = NOW.toISOString()) {
  const base = systemFixture(NOW);
  const [main] = base.ai.llm.providers;
  if (!main) throw new Error("el fixture trae un proveedor");
  const last_call = { last_ok_at, last_error_at: null, last_error_kind: null };
  return {
    ...base,
    guard: { ...base.guard, is_prod_in_dev: false },
    ai: { ...base.ai, llm: { backend: "api", providers: [{ ...main, status: "ok", last_call }] } },
  };
}

const usage = usageFixture(30);
const responses: Record<string, unknown> = {};

function show(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <HomeView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  responses["/v1/admin/system"] = healthy();
  responses["/v1/admin/usage"] = {
    ...usage,
    month: { ...usage.month, cost_micros: 1_000_000, estimated_cost_micros: 0 },
  };
  responses["/v1/admin/moat"] = moatFixture("7d");
  vi.spyOn(api, "get").mockImplementation(async (path: string) => {
    const body = responses[path.split("?")[0] ?? ""];
    if (body === undefined) throw new Error("caído");
    return body as never;
  });
});
afterEach(() => vi.restoreAllMocks());

const title = (name: string) => screen.findByRole("heading", { level: 1, name });

describe("HomeView", () => {
  it("con todo leído dice que está todo andando", async () => {
    show();
    expect(await title("Está todo andando")).toBeInTheDocument();
  });

  it("si el backend se cae no se queda con el estado de antes", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(qk.admin.system(), healthy());
    delete responses["/v1/admin/system"];
    show(client);
    expect(await title("No pudimos ver cómo está todo")).toBeInTheDocument();
  });

  it("si no llega el gasto no da todo por bueno", async () => {
    delete responses["/v1/admin/usage"];
    show();
    expect(await title("Todo responde, pero falta un dato")).toBeInTheDocument();
    expect(screen.getByText(/no sabemos el gasto del mes/)).toBeInTheDocument();
  });

  it("si la IA nunca contestó no da por bueno el saldo", async () => {
    responses["/v1/admin/system"] = healthy(null);
    show();
    expect(await title("Todo responde, pero falta un dato")).toBeInTheDocument();
    expect(screen.getByText(/si queda saldo de IA/)).toBeInTheDocument();
  });
});
