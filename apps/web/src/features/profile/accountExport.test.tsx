import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { ApiError, configureApi } from "@ynara/core/api";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { useAccountExport } from "./api";
import { accountExportErrorMessage, CONTRACT_ERROR_MESSAGE } from "./download";
import { buildAccountExport } from "./mocks";

/**
 * `useAccountExport` contra un fetch stubbeado (misma frontera que
 * `useChatStream.test.ts`: sin `setupServer`). Cubre que valida con Zod, que
 * devuelve el crudo intacto y que un 429 llega con sus headers.
 */

function stubFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const fetchImpl = vi.fn(
    async () =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: {
          "Content-Type": typeof body === "string" ? "text/plain" : "application/json",
          ...headers,
        },
      }),
  );
  configureApi({ baseUrl: "http://api.test", getToken: () => null, fetchImpl });
  return fetchImpl;
}

function renderExportHook() {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useAccountExport(), { wrapper });
}

async function runExport() {
  const { result } = renderExportHook();
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.mutateAsync().catch((e: unknown) => e);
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

describe("useAccountExport", () => {
  it("pide GET /v1/users/me/export y devuelve el parseado y el crudo intacto", async () => {
    // El export del mock MSW tiene que pasar el schema (si no, el modo mocks rompe).
    const body = { ...buildAccountExport(new Date()), campo_nuevo_del_backend: 1 };
    const fetchImpl = stubFetch(200, body);

    const outcome = (await runExport()) as { parsed: unknown; raw: unknown };

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://api.test/v1/users/me/export",
      expect.objectContaining({ method: "GET" }),
    );
    // El crudo conserva lo que el mirror no declara; el parseado lo descarta.
    expect(outcome.raw).toEqual(body);
    expect(outcome.parsed).not.toHaveProperty("campo_nuevo_del_backend");
  });

  it("rechaza una respuesta mal formada con un ZodError", async () => {
    stubFetch(200, { version: 1, exported_at: "ayer", profile: {} });
    expect(await runExport()).toBeInstanceOf(ZodError);
  });

  it("un 429 llega como ApiError con el Retry-After a mano", async () => {
    stubFetch(429, { detail: "demasiados intentos, intente mas tarde" }, { "Retry-After": "900" });
    const outcome = await runExport();

    expect(outcome).toBeInstanceOf(ApiError);
    expect((outcome as ApiError).status).toBe(429);
    expect(accountExportErrorMessage(outcome)).toBe(
      "Hubo varias descargas hace poco. Probá de nuevo en 15 minutos, como mucho.",
    );
  });
});

describe("accountExportErrorMessage", () => {
  const rateLimited = (retryAfter: string) =>
    new ApiError(429, null, undefined, new Headers({ "Retry-After": retryAfter }));

  it("redondea el plazo para arriba", () => {
    expect(accountExportErrorMessage(rateLimited("30"))).toContain("en un minuto, como mucho");
    expect(accountExportErrorMessage(rateLimited("61"))).toContain("en 2 minutos, como mucho");
    expect(accountExportErrorMessage(rateLimited("3600"))).toContain("en una hora, como mucho");
    expect(accountExportErrorMessage(rateLimited("5400"))).toContain("en 2 horas, como mucho");
  });

  it("sin plazo legible no inventa uno", () => {
    expect(accountExportErrorMessage(rateLimited("pronto"))).toBe(
      "Hubo varias descargas hace poco. Probá de nuevo en un rato.",
    );
  });

  it("si la respuesta no pasa el mirror no invita a reintentar", () => {
    expect(accountExportErrorMessage(new ZodError([]))).toBe(CONTRACT_ERROR_MESSAGE);
    expect(CONTRACT_ERROR_MESSAGE).not.toMatch(/intentá de nuevo/i);
  });

  it("cualquier otro error da el mensaje genérico", () => {
    const generic = "No pude descargar tus datos. Fijate si tenés conexión y probá de nuevo.";
    expect(accountExportErrorMessage(new ApiError(500, null))).toBe(generic);
    expect(accountExportErrorMessage(new Error("red"))).toBe(generic);
  });
});
