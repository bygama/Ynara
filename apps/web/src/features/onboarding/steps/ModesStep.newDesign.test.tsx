import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El último paso con el diseño nuevo: guarda la cuenta, ofrece anotar lo primero y recién
 * después cierra. El envío y los pendientes van contra el doble del cliente HTTP.
 */

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: http,
}));

const { useUserStore } = await import("@/stores/user");
const { useCelebrationStore } = await import("../celebration");
const { useOnboardingStore } = await import("../store");
const { ModesStep } = await import("./ModesStep");

const TASK = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Pagar la luz",
  status: "pending",
  scheduled_at: null,
  duration_min: null,
};
const bodiesOf = (path: string) =>
  http.post.mock.calls.filter(([url]) => url === path).map(([, body]) => body);

beforeEach(() => {
  // Miércoles 30 de diciembre de 2026, 10:00.
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 11, 30, 10, 0) });
  for (const fn of [nav.push, nav.replace, http.get, http.post, http.patch]) fn.mockReset();
  http.patch.mockResolvedValue({});
  http.post.mockImplementation(async (url: string) => (url === "/v1/tasks" ? TASK : {}));
  useUserStore.getState().reset();
  useCelebrationStore.getState().end();
  const draft = useOnboardingStore.getState();
  draft.reset();
  draft.setAuth({ userId: "u1", token: "t1", mode: "signup" });
  draft.setDisplayName("Mateo");
  draft.setStep("modos");
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModesStep />
    </QueryClientProvider>,
  );
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

async function reachFirstThing() {
  const user = setup();
  await user.click(screen.getByRole("checkbox", { name: "Estudio" }));
  await user.click(screen.getByRole("button", { name: "Listo" }));
  const field = await screen.findByRole("textbox", { name: "Para no olvidarte" });
  return { user, field };
}

describe("ModesStep, diseño nuevo", () => {
  it("son casillas, dice que se pueden elegir varias y manda en el orden en que se tocaron", async () => {
    const user = setup();
    const group = screen.getByRole("group", { name: "Podés elegir más de una." });
    await user.click(within(group).getByRole("checkbox", { name: "Vida" }));
    await user.click(within(group).getByRole("checkbox", { name: "Estudio" }));
    expect(within(group).getAllByRole("checkbox", { checked: true })).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Listo" }));
    await waitFor(() => expect(bodiesOf("/v1/onboarding")).toHaveLength(1));
    expect(bodiesOf("/v1/onboarding")[0]).toMatchObject({
      display_name: "Mateo",
      interested_modes: ["vida", "estudio"],
    });
  });

  it("sin elegir nada no guarda y lo dice", async () => {
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Listo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Elegí al menos uno");
    expect(http.post).not.toHaveBeenCalled();
  });

  it("si no se pudo guardar, se queda en el paso y no muestra el error del servidor", async () => {
    http.post.mockRejectedValue(new Error("connection refused: db-1"));
    const user = setup();
    await user.click(screen.getByRole("checkbox", { name: "Estudio" }));
    await user.click(screen.getByRole("button", { name: "Listo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No pude guardar tus datos. Probá de nuevo en un rato.",
    );
    expect(screen.getByRole("checkbox", { name: "Estudio" })).toBeChecked();
    expect(useUserStore.getState().onboardingCompleted).toBe(false);
  });
});

describe("el primer logro", () => {
  it("con día y hora: muestra lo que entendió y lo anota con esa fecha", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz el viernes a las 18");
    expect(screen.getByText("«Pagar la luz»").parentElement).toHaveTextContent(
      "Anoto «Pagar la luz», el viernes 18 hs.",
    );
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription("Anoto «Pagar la luz», el viernes 18 hs.");
    await user.click(submit);

    expect(await screen.findByText("Listo, te estoy esperando.")).toBeInTheDocument();
    expect(screen.getByText("«Pagar la luz» ya está en Hoy.")).toBeInTheDocument();
    const [body] = bodiesOf("/v1/tasks") as { title: string; scheduled_at: string }[];
    expect(body?.title).toBe("Pagar la luz");
    expect(new Date(body?.scheduled_at ?? 0)).toEqual(new Date(2027, 0, 1, 18, 0));

    vi.advanceTimersByTime(1500);
    expect(nav.replace).toHaveBeenCalledWith("/hoy?welcome=true");
  });

  it("con día y sin hora, dice que supone las 9", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz mañana");
    expect(screen.getByRole("button", { name: "Anotarlo" })).toHaveAccessibleDescription(
      "Anoto «Pagar la luz», mañana a las 9, porque no me dijiste la hora.",
    );
  });

  it("para hoy y sin hora queda sin hora: las 9 ya pasaron", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz hoy");
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription("Anoto «Pagar la luz», para hoy.");
    await user.click(submit);
    await waitFor(() => expect(bodiesOf("/v1/tasks")).toEqual([{ title: "Pagar la luz" }]));
  });

  it("sin día no inventa una fecha ni pierde la hora escrita", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("llamar a mamá a las 19");
    expect(screen.getByRole("button", { name: "Anotarlo" })).toHaveAccessibleDescription(
      "Anoto «Llamar a mamá a las 19», sin fecha.",
    );
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    await waitFor(() =>
      expect(bodiesOf("/v1/tasks")).toEqual([{ title: "Llamar a mamá a las 19" }]),
    );
  });

  it("un ejemplo queda escrito en el campo, con el foco ahí", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(screen.getByRole("button", { name: "Pagar la luz el viernes" }));
    expect(field).toHaveValue("Pagar la luz el viernes");
    expect(field).toHaveFocus();
  });

  it("se puede saltar sin anotar nada", async () => {
    const { user } = await reachFirstThing();
    expect(screen.getByRole("button", { name: "Anotarlo" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Ahora no" }));
    expect(screen.getByText("Listo, te estoy esperando.")).toBeInTheDocument();
    expect(bodiesOf("/v1/tasks")).toEqual([]);
  });

  it("si no se pudo anotar, lo escrito sigue ahí", async () => {
    const { user, field } = await reachFirstThing();
    http.post.mockRejectedValue(new Error("boom"));
    await user.click(field);
    await user.paste("pagar la luz");
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No pude anotarlo.");
    expect(field).toHaveValue("pagar la luz");
  });
});
