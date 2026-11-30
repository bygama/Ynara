import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { ApiError, configureApi } from "@ynara/core/api";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { useDeleteAccount } from "./api";

/**
 * `useDeleteAccount` contra un fetch stubbeado (misma frontera que
 * `accountExport.test.tsx`). Cubre el método, el body, el 204 sin cuerpo, el 403 de la
 * contraseña mal y que una contraseña vacía no sale.
 */

function stubFetch(response: () => Response) {
  const fetchImpl = vi.fn(async () => response());
  configureApi({ baseUrl: "http://api.test", getToken: () => "t1", fetchImpl });
  return fetchImpl;
}

async function runDelete(password: string) {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDeleteAccount(), { wrapper });
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.mutateAsync({ password }).catch((e: unknown) => e);
  });
  return outcome;
}

afterEach(() => {
  configureApi({
    baseUrl: "http://localhost:8080",
    getToken: () => null,
    fetchImpl: (input, init) => fetch(input, init),
  });
});

describe("useDeleteAccount", () => {
  it("manda DELETE /v1/users/me con la contraseña y resuelve con el 204", async () => {
    const fetchImpl = stubFetch(() => new Response(null, { status: 204 }));

    expect(await runDelete("secreta-123")).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://api.test/v1/users/me",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ password: "secreta-123" }),
      }),
    );
  });

  it("la contraseña mal llega como ApiError 403", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ detail: "contrasena incorrecta" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const outcome = await runDelete("otra-cosa");
    expect(outcome).toBeInstanceOf(ApiError);
    expect((outcome as ApiError).status).toBe(403);
  });

  it("una contraseña vacía no sale", async () => {
    const fetchImpl = stubFetch(() => new Response(null, { status: 204 }));

    expect(await runDelete("")).toBeInstanceOf(ZodError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
