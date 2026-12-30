import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAvisosStore } from "@/features/today/avisosStore";
import { qk } from "@/lib/queryKeys";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";
import { AccountScope } from "./AccountScope";

/** Otra pestaña guarda algo: acá llega por el evento `storage`. */
function otherTab(user: { userId: string | null; token: string | null }) {
  const value = JSON.stringify({ state: { refreshToken: null, ...user }, version: 0 });
  localStorage.setItem("ynara.user", value);
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "ynara.user" })));
}

let client: QueryClient;
beforeEach(() => {
  localStorage.clear();
  useUserStore.getState().setAuth({ userId: "a", token: "ta" });
  client = new QueryClient();
  client.setQueryData(qk.today.tasks(), ["pendiente de A"]);
  useAvisosStore.getState().resolve("aviso", "descartado");
  useActiveModeStore.getState().setMode("bienestar");
  render(
    <QueryClientProvider client={client}>
      <AccountScope>
        <input aria-label="Nota" />
      </AccountScope>
    </QueryClientProvider>,
  );
});
afterEach(() => {
  useUserStore.getState().reset();
  useActiveModeStore.getState().reset();
  useAvisosStore.getState().reset();
  localStorage.clear();
});

describe("al cambiar de cuenta", () => {
  it("en otra pestaña, acá no queda nada de la anterior ni se pisa lo de la nueva", async () => {
    await userEvent.type(screen.getByLabelText("Nota"), "de A");
    // La otra pestaña limpió lo de A y B ya eligió su modo.
    localStorage.setItem(
      "ynara.active-mode",
      JSON.stringify({ state: { mode: "estudio", auto: false }, version: 0 }),
    );
    otherTab({ userId: "b", token: "tb" });
    expect(client.getQueryData(qk.today.tasks())).toBeUndefined();
    expect(useAvisosStore.getState().resolved.size).toBe(0);
    expect(useActiveModeStore.getState().mode).toBe("estudio");
    expect(screen.getByLabelText("Nota")).toHaveValue("");
    expect(useUserStore.getState()).toMatchObject({ userId: "b", token: "tb" });
  });

  it("al salir en otra pestaña, también se vacía", () => {
    otherTab({ userId: null, token: null });
    expect(client.getQueryData(qk.today.tasks())).toBeUndefined();
  });

  it("si solo se renovó la sesión, no toca nada", async () => {
    await userEvent.type(screen.getByLabelText("Nota"), "de A");
    otherTab({ userId: "a", token: "ta2" });
    expect(client.getQueryData(qk.today.tasks())).toEqual(["pendiente de A"]);
    expect(screen.getByLabelText("Nota")).toHaveValue("de A");
  });
});
