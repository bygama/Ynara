import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { ApiError, configureApi } from "@ynara/core/api";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { qk } from "@/lib/queryKeys";
import { useDeleteAccount, useDeleteChallenge } from "./api";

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

  it("tras el reset la contraseña no queda en el MutationCache", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ detail: "contrasena incorrecta" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useDeleteAccount(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ password: "secreta-123" }).catch(() => undefined);
    });
    // Con el observer enganchado la mutation sigue ahí (es lo que muestra el error).
    expect(queryClient.getMutationCache().getAll()).toHaveLength(1);

    await act(async () => {
      result.current.reset();
      // El gc de `gcTime: 0` corre en un setTimeout(0).
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  });

  it("una contraseña vacía no sale", async () => {
    const fetchImpl = stubFetch(() => new Response(null, { status: 204 }));

    expect(await runDelete("")).toBeInstanceOf(ZodError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("useDeleteChallenge", () => {
  it("pide el desafío por POST y devuelve el nonce; apagado no pide nada", async () => {
    const fetchImpl = stubFetch(
      () =>
        new Response(JSON.stringify({ nonce: "nonce-sintetico" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const off = renderHook(() => useDeleteChallenge({ enabled: false }), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(off.result.current.data).toBeUndefined();
    expect(off.result.current.fetchStatus).toBe("idle");
    expect(fetchImpl).not.toHaveBeenCalled();
    off.unmount();

    const { result } = renderHook(() => useDeleteChallenge({ enabled: true }), { wrapper });
    await vi.waitFor(() => expect(result.current.data).toEqual({ nonce: "nonce-sintetico" }));
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/v1/users/me/delete-challenge");
    expect(init.method).toBe("POST");
  });

  it("no guarda el nonce entre usos: cada montaje pide uno nuevo", async () => {
    const fetchImpl = stubFetch(
      () =>
        new Response(JSON.stringify({ nonce: "nonce-sintetico" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const first = renderHook(() => useDeleteChallenge({ enabled: true }), { wrapper });
    await vi.waitFor(() => expect(first.result.current.data).toBeDefined());
    first.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queryClient.getQueryData(qk.profile.deleteChallenge())).toBeUndefined();
    const second = renderHook(() => useDeleteChallenge({ enabled: true }), { wrapper });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    second.unmount();
  });
});
