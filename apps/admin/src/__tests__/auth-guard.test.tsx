import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "@/components/shell/AuthGuard";
import { ADMIN_SESSION_TTL_MS, useAdminStore } from "@/stores/admin";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

/**
 * Una carga directa o una recarga de una página del panel hidrata el HTML del
 * server: en ese primer render, `useAdminStore` devuelve el estado inicial (sin
 * token) aunque la sesión ya esté recuperada de sessionStorage. El guard no puede
 * decidir con ese valor, o rebota al login a quien tiene la sesión abierta.
 */
function hydrateGuard() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  return render(
    <AuthGuard>
      <p>panel</p>
    </AuthGuard>,
    { container, hydrate: true },
  );
}

afterEach(() => {
  replace.mockReset();
  useAdminStore.getState().reset();
});

describe("AuthGuard al hidratar una carga directa", () => {
  it("con la sesión vigente muestra el panel y no rebota al login", async () => {
    useAdminStore.setState({
      adminId: "a",
      token: "t",
      displayName: "",
      expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
    });
    hydrateGuard();
    expect(await screen.findByText("panel")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("sin sesión rebota al login", async () => {
    hydrateGuard();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(screen.queryByText("panel")).not.toBeInTheDocument();
  });

  it("con la sesión vencida la baja y rebota al login", async () => {
    useAdminStore.setState({
      adminId: "a",
      token: "t",
      displayName: "",
      expiresAt: Date.now() - 1,
    });
    hydrateGuard();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(useAdminStore.getState().token).toBeNull();
  });
});
