import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invitesFixture } from "@/fixtures/invites";

/**
 * La baja de un código no tiene vuelta atrás desde el panel: se pide confirmación en
 * la fila, cada botón nombra su código para el lector de pantalla y un error de la
 * baja se anuncia en una región `aria-live`. Los hooks se reemplazan: acá se prueba la
 * pantalla, no la red.
 */

const deactivate = vi.hoisted(() => ({
  mutate: vi.fn(),
  reset: vi.fn(),
  isPending: false,
  isError: false,
  variables: undefined as string | undefined,
}));

const BETA_ID = invitesFixture().items.find((invite) => invite.code === "BETA-UNSAM")?.id;

vi.mock("../hooks/useInvites", () => ({
  useInvites: () => ({ data: invitesFixture(), isPending: false, isError: false }),
  useCreateInvite: () => ({ mutate: vi.fn(), isPending: false, isError: false, data: undefined }),
  useDeactivateInvite: () => deactivate,
  createInviteErrorCopy: () => "",
}));

const { InvitesScreen } = await import("./InvitesScreen");

beforeEach(() => {
  deactivate.mutate.mockReset();
  deactivate.reset.mockReset();
  deactivate.isError = false;
  deactivate.isPending = false;
  deactivate.variables = undefined;
});

describe("InvitesScreen — baja de un código", () => {
  it("pide confirmación antes de dar de baja y cada botón nombra su código", async () => {
    const user = userEvent.setup();
    render(<InvitesScreen />);

    await user.click(screen.getByRole("button", { name: "Dar de baja el código BETA-UNSAM" }));
    expect(deactivate.mutate).not.toHaveBeenCalled();

    // El nombre accesible contiene el texto visible (WCAG 2.5.3) y la advertencia
    // queda atada al botón; el foco pasa a la confirmación.
    const confirm = screen.getByRole("button", { name: "Confirmar baja del código BETA-UNSAM" });
    expect(confirm).toHaveAccessibleDescription("No se puede deshacer.");
    expect(confirm).toHaveFocus();

    await user.click(confirm);
    expect(deactivate.mutate).toHaveBeenCalledWith(BETA_ID, expect.anything());
  });

  it("cancelar vuelve al botón de baja, con el foco, sin tocar nada", async () => {
    const user = userEvent.setup();
    render(<InvitesScreen />);

    await user.click(screen.getByRole("button", { name: "Dar de baja el código BETA-UNSAM" }));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(deactivate.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Dar de baja el código BETA-UNSAM" })).toHaveFocus();
  });

  it("un error de la baja dice qué código falló, en una región aria-live", () => {
    deactivate.isError = true;
    deactivate.variables = BETA_ID;
    render(<InvitesScreen />);

    const message = screen.getByText(
      "No pudimos dar de baja el código BETA-UNSAM. Reintentá en un momento.",
    );
    expect(message.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
  });

  it("mientras corre una baja, no se puede abrir otra", () => {
    deactivate.isPending = true;
    render(<InvitesScreen />);

    expect(screen.getByRole("button", { name: "Dar de baja el código BETA-UNSAM" })).toBeDisabled();
  });

  it("un código ya dado de baja no ofrece el botón", () => {
    render(<InvitesScreen />);
    expect(
      screen.queryByRole("button", { name: "Dar de baja el código W3TZ9BNC6D" }),
    ).not.toBeInTheDocument();
  });
});
