import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import {
  useChangePassword,
  usePasswordChallenge,
  useRevokeOtherSessions,
  useSetPassword,
} from "@ynara/core/features/profile";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { qk } from "@/lib/queryKeys";

/**
 * Los hooks de la contraseña y las sesiones con un `QueryClient` de verdad: cuándo guardan los
 * tokens nuevos y qué dejan en el cache. La red se mockea.
 */
const post = vi.fn();
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { post: (...args: unknown[]) => post(...args) },
}));

const TOKENS = { access_token: "a2", token_type: "bearer", refresh_token: "r2" };
const newPassword = "nueva-clave-77";

function setup() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper, saveTokens: vi.fn() };
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue(TOKENS);
});

describe("tokens nuevos de la sesión", () => {
  it("crear la contraseña los guarda antes de refrescar el perfil", async () => {
    const { client, wrapper, saveTokens } = setup();
    // Un refetch de `me` con el token viejo daría 401 y cerraría la sesión.
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useSetPassword({ saveTokens }), { wrapper });

    await act(() => result.current.mutateAsync({ googleCredential: "id-token", newPassword }));

    expect(saveTokens).toHaveBeenCalledExactlyOnceWith(TOKENS);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.profile.me() });
    expect(saveTokens.mock.invocationCallOrder[0]).toBeLessThan(
      invalidate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("cambiarla y cerrar las otras sesiones también los guardan, y no los devuelven", async () => {
    const { wrapper, saveTokens } = setup();
    const change = renderHook(() => useChangePassword({ saveTokens }), { wrapper });
    const revoke = renderHook(
      () => useRevokeOtherSessions({ saveTokens, getRefreshToken: () => "r1" }),
      { wrapper },
    );

    await act(() =>
      change.result.current.mutateAsync({ currentPassword: "vieja-clave-11", newPassword }),
    );
    await act(() => revoke.result.current.mutateAsync());

    expect(saveTokens.mock.calls).toEqual([[TOKENS], [TOKENS]]);
    expect(change.result.current.data).toBeUndefined();
  });

  it("si la sesión se renovó en el medio, cerrar las otras reintenta con el refresh nuevo", async () => {
    let stored = "r1";
    post.mockImplementationOnce(async () => {
      stored = "r1-rotado";
      throw new ApiError(403, null);
    });
    const { wrapper, saveTokens } = setup();
    const { result } = renderHook(
      () => useRevokeOtherSessions({ saveTokens, getRefreshToken: () => stored }),
      { wrapper },
    );

    await act(() => result.current.mutateAsync());

    expect(post.mock.calls.map(([, body]) => body)).toEqual([
      { refresh_token: "r1" },
      { refresh_token: "r1-rotado" },
    ]);
    expect(saveTokens).toHaveBeenCalledExactlyOnceWith(TOKENS);
  });

  it("un 403 con el mismo refresh no se repite, y sin refresh no sale ningún pedido", async () => {
    post.mockRejectedValue(new ApiError(403, null));
    const { wrapper, saveTokens } = setup();
    let stored: string | null = "r1";
    const { result } = renderHook(
      () => useRevokeOtherSessions({ saveTokens, getRefreshToken: () => stored }),
      { wrapper },
    );

    await act(() => expect(result.current.mutateAsync()).rejects.toMatchObject({ status: 403 }));
    expect(post).toHaveBeenCalledTimes(1);
    stored = null;
    await act(() => expect(result.current.mutateAsync()).rejects.toMatchObject({ status: 403 }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(saveTokens).not.toHaveBeenCalled();
  });

  it("si el backend no lo hace, no guarda nada y el error llega con su status", async () => {
    post.mockRejectedValue(new ApiError(403, { detail: "contrasena incorrecta" }));
    const { wrapper, saveTokens } = setup();
    const { result } = renderHook(() => useChangePassword({ saveTokens }), { wrapper });

    act(() => result.current.mutate({ currentPassword: "otra", newPassword }));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ status: 403 });
    expect(saveTokens).not.toHaveBeenCalled();
  });

  it("las contraseñas no quedan en el cache al desmontar", async () => {
    const { client, wrapper, saveTokens } = setup();
    const { result, unmount } = renderHook(() => useChangePassword({ saveTokens }), { wrapper });
    await act(() => result.current.mutateAsync({ currentPassword: "vieja-clave-11", newPassword }));

    unmount();

    await waitFor(() => expect(client.getMutationCache().getAll()).toEqual([]));
  });
});

describe("usePasswordChallenge", () => {
  it("pide el nonce solo mientras está habilitado", async () => {
    post.mockResolvedValue({ nonce: "n1" });
    const { wrapper } = setup();
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => usePasswordChallenge({ enabled }),
      { wrapper, initialProps: { enabled: false } },
    );
    expect(post).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => expect(result.current.data).toEqual({ nonce: "n1" }));
  });
});
