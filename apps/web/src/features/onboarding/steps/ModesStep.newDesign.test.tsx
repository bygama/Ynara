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
const REMINDER = {
  id: "00000000-0000-4000-8000-000000000002",
  text: "Pagar la luz",
  remind_at: "2027-01-01T18:00:00-03:00",
  status: "pending",
  recurrence: null,
  series_id: null,
};
const bodiesOf = (path: string) =>
  http.post.mock.calls.filter(([url]) => url === path).map(([, body]) => body);

beforeEach(() => {
  // Miércoles 30 de diciembre de 2026, 10:00.
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 11, 30, 10, 0) });
  for (const fn of [nav.push, nav.replace, http.get, http.post, http.patch]) fn.mockReset();
  http.patch.mockResolvedValue({});
  http.post.mockImplementation(async (url: string) =>
    url === "/v1/tasks" ? TASK : url === "/v1/reminders" ? REMINDER : {},
  );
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
  it("con día y hora: muestra lo que entendió y crea un recordatorio", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz el viernes a las 18");
    expect(screen.getByText("«Pagar la luz»").parentElement).toHaveTextContent(
      "Te armo un recordatorio: «Pagar la luz», el viernes 18 hs.",
    );
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription(
      "Te armo un recordatorio: «Pagar la luz», el viernes 18 hs.",
    );
    await user.click(submit);

    expect(await screen.findByText("Listo, te estoy esperando.")).toBeInTheDocument();
    expect(
      screen.getByText("Recordatorio para el viernes 18 hs: «Pagar la luz»."),
    ).toBeInTheDocument();
    const [body] = bodiesOf("/v1/reminders") as { text: string; remind_at: string }[];
    expect(body?.text).toBe("Pagar la luz");
    expect(new Date(body?.remind_at ?? 0)).toEqual(new Date(2027, 0, 1, 18, 0));
    expect(bodiesOf("/v1/tasks")).toEqual([]);

    // Alcanza para leerla: no se va sola enseguida, y se puede seguir antes.
    vi.advanceTimersByTime(3000);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Recordatorio para el viernes 18 hs");
    expect(screen.getByRole("button", { name: "Ir a Hoy" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Ir a Hoy" }));
    expect(nav.replace).toHaveBeenCalledWith("/hoy?welcome=true");
  });

  it.each([
    [
      "tomar la pastilla todos los días a las 9",
      "«Tomar la pastilla», todos los días. El primero, mañana 9 hs.",
      { text: "Tomar la pastilla", recurrence: "RRULE:FREQ=DAILY" },
      new Date(2026, 11, 31, 9, 0),
    ],
    [
      "sacar la basura los lunes y jueves a las 20",
      "«Sacar la basura», los lunes y jueves. El primero, mañana 20 hs.",
      { text: "Sacar la basura", recurrence: "RRULE:FREQ=WEEKLY;BYDAY=MO,TH" },
      new Date(2026, 11, 31, 20, 0),
    ],
    [
      "tomar agua todos los días",
      "«Tomar agua», todos los días. El primero, mañana a las 9, porque no me dijiste la hora.",
      { text: "Tomar agua", recurrence: "RRULE:FREQ=DAILY" },
      new Date(2026, 11, 31, 9, 0),
    ],
  ])("«%s» se repite de verdad", async (text, plan, body, at) => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste(text);
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription(`Te armo un recordatorio: ${plan}`);
    await user.click(submit);
    await waitFor(() => expect(bodiesOf("/v1/reminders")).toHaveLength(1));
    const [sent] = bodiesOf("/v1/reminders") as { remind_at: string }[];
    expect(sent).toMatchObject(body);
    expect(new Date(sent?.remind_at ?? 0)).toEqual(at);
  });

  it.each([
    [
      "gym de lunes a viernes a las 7",
      "«Gym», de lunes a viernes. El primero, ",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      new Date(2026, 11, 30, 19, 0),
      "hoy a las 7 de la tarde.",
      new Date(2026, 11, 31, 7, 0),
      "mañana a las 7 de la mañana.",
    ],
    [
      "dentista el viernes 6:30",
      "«Dentista», ",
      undefined,
      new Date(2027, 0, 1, 18, 30),
      "el viernes a las 6:30 de la tarde.",
      new Date(2027, 0, 1, 6, 30),
      "el viernes a las 6:30 de la mañana.",
    ],
  ])("«%s»: dice que supone la tarde, y se cambia con un toque", async (text, plan, recurrence, evening, eveningText, morning, morningText) => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste(text);
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription(`Te armo un recordatorio: ${plan}${eveningText}`);
    await user.click(screen.getByRole("button", { name: "Es a la mañana" }));
    expect(submit).toHaveAccessibleDescription(`Te armo un recordatorio: ${plan}${morningText}`);
    await user.click(screen.getByRole("button", { name: "Es a la tarde" }));
    expect(submit).toHaveAccessibleDescription(`Te armo un recordatorio: ${plan}${eveningText}`);
    await user.click(screen.getByRole("button", { name: "Es a la mañana" }));

    // Al cambiar el texto vuelve a lo de siempre.
    await user.clear(field);
    await user.click(field);
    await user.paste(text);
    expect(submit).toHaveAccessibleDescription(`Te armo un recordatorio: ${plan}${eveningText}`);

    // Falla, se cambia y se prueba de nuevo: va lo elegido ahora.
    http.post.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(submit);
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Es a la mañana" }));
    await user.click(submit);
    await waitFor(() => expect(bodiesOf("/v1/reminders")).toHaveLength(2));
    const sent = bodiesOf("/v1/reminders") as { remind_at: string; recurrence?: string }[];
    expect(sent.map((b) => new Date(b.remind_at))).toEqual([evening, morning]);
    expect(sent[1]?.recurrence).toBe(recurrence);
  });

  it("si la hora está clara, o a la mañana ya pasó, no ofrece cambiarla", async () => {
    const { user, field } = await reachFirstThing();
    for (const text of ["gym mañana 7 am", "gym mañana a las 9", "gym hoy a las 7"]) {
      await user.clear(field);
      await user.click(field);
      await user.paste(text);
      expect(screen.getByRole("button", { name: "Anotarlo" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: /^Es a la/ })).toBeNull();
    }
  });

  it.each([
    [
      "los lunes de 19 a 20 yoga",
      "Te armo un recordatorio: «Yoga», los lunes. El primero, el lunes 19 hs.",
    ],
    [
      "antibiótico todos los días a las 8 hasta el viernes",
      "Te armo un recordatorio: «Antibiótico todos los días a las 8 hasta el viernes», mañana 8 hs. Te aviso esta sola vez: cómo se repite lo elegís en la Agenda.",
    ],
    [
      "pagar la tarjeta todos los 10",
      "Queda en tus pendientes: «Pagar la tarjeta todos los 10», sin fecha, porque no entendí cada cuánto se repite.",
    ],
    ...["8 pm", "20", "20 hs"].map((hour) => [
      `sacar la basura todos los días antes de las ${hour}`,
      `Queda en tus pendientes: «Sacar la basura todos los días antes de las ${hour}», sin fecha, porque no me quedó clara la hora.`,
    ]),
    [
      "regar todos los días a las 8 antes de las 9",
      "Te armo un recordatorio: «Regar antes de las 9», todos los días. El primero, mañana 8 hs.",
    ],
  ])("«%s»", async (text, plan) => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste(text);
    expect(screen.getByRole("button", { name: "Anotarlo" })).toHaveAccessibleDescription(plan);
  });

  it.each([
    "Pagar el alquiler cada 15 días a las 10",
    "Gimnasio lunes y jueves a las 19",
    "Pastilla todos los días a las 9 y a las 21",
  ])("«%s»: avisa que es una sola vez y no recorta lo que dijiste", async (text) => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste(text);
    const description = screen.getByRole("button", { name: "Anotarlo" });
    expect(description).toHaveAccessibleDescription(/Te aviso esta sola vez/);
    expect(description).toHaveAccessibleDescription(new RegExp(`«${text}»`));
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    await waitFor(() => expect(bodiesOf("/v1/reminders")).toHaveLength(1));
    expect(bodiesOf("/v1/reminders")[0]).not.toHaveProperty("recurrence");
  });

  it.each([
    ["pagar la luz el viernes a las 18", "/v1/reminders", { ...REMINDER, remind_at: "FECHA" }],
    ["pagar la luz", "/v1/tasks", TASK],
  ])("«%s»: si se guardó y se perdió la respuesta, probar de nuevo no lo duplica", async (text, path, saved) => {
    const { user, field } = await reachFirstThing();
    const stored: object[] = [];
    http.get.mockImplementation(async (url: string) =>
      url.startsWith(path) ? { items: stored, total: stored.length } : { items: [], total: 0 },
    );
    http.post.mockImplementation(async (_url: string, body: { remind_at?: string }) => {
      stored.push(body.remind_at ? { ...saved, remind_at: body.remind_at } : saved);
      throw new TypeError("Failed to fetch");
    });
    await user.click(field);
    await user.paste(text);
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No pude anotarlo.");
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    expect(await screen.findByText("Listo, te estoy esperando.")).toBeInTheDocument();
    expect(bodiesOf(path)).toHaveLength(1);
  });

  it("si de verdad no se había guardado, el reintento lo crea", async () => {
    const { user, field } = await reachFirstThing();
    http.get.mockResolvedValue({ items: [], total: 0 });
    http.post.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(field);
    await user.paste("pagar la luz");
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    expect(await screen.findByText("Listo, te estoy esperando.")).toBeInTheDocument();
    expect(bodiesOf("/v1/tasks")).toHaveLength(2);
  });

  it("con día y sin hora, dice que supone las 9", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz mañana");
    expect(screen.getByRole("button", { name: "Anotarlo" })).toHaveAccessibleDescription(
      "Te armo un recordatorio: «Pagar la luz», mañana a las 9, porque no me dijiste la hora.",
    );
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    expect(
      await screen.findByText("Recordatorio para mañana 9 hs: «Pagar la luz»."),
    ).toBeInTheDocument();
  });

  it("para hoy y sin hora es un pendiente: las 9 ya pasaron", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz hoy");
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription(
      "Queda en tus pendientes: «Pagar la luz», para hoy. Con una hora, es un recordatorio.",
    );
    await user.click(submit);
    await waitFor(() => expect(bodiesOf("/v1/tasks")).toEqual([{ title: "Pagar la luz" }]));
    expect(await screen.findByText("«Pagar la luz» ya está en tus pendientes.")).toBeVisible();
    expect(bodiesOf("/v1/reminders")).toEqual([]);
  });

  it("si ese momento ya pasó es un pendiente, con el texto entero", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz hoy a las 8:00 de la mañana");
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    await waitFor(() =>
      expect(bodiesOf("/v1/tasks")).toEqual([
        { title: "Pagar la luz hoy a las 8:00 de la mañana" },
      ]),
    );
    expect(bodiesOf("/v1/reminders")).toEqual([]);
  });

  it("si el momento pasa antes de mandarlo, queda como pendiente", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("pagar la luz hoy a las 10:05 de la mañana");
    vi.setSystemTime(new Date(2026, 11, 30, 10, 6));
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    await waitFor(() => expect(bodiesOf("/v1/tasks")).toHaveLength(1));
    expect(bodiesOf("/v1/reminders")).toEqual([]);
  });

  it("con hora y sin día, es para la próxima vez que llega esa hora, y se ve cuándo", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("llamar a mamá a las 19");
    expect(screen.getByRole("button", { name: "Anotarlo" })).toHaveAccessibleDescription(
      "Te armo un recordatorio: «Llamar a mamá», hoy 19 hs.",
    );
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    await waitFor(() => expect(bodiesOf("/v1/reminders")).toHaveLength(1));
    const [body] = bodiesOf("/v1/reminders") as { text: string; remind_at: string }[];
    expect(body?.text).toBe("Llamar a mamá");
    expect(new Date(body?.remind_at ?? 0)).toEqual(new Date(2026, 11, 30, 19, 0));
  });

  it("sin día ni hora es un pendiente, y lo dice", async () => {
    const { user, field } = await reachFirstThing();
    await user.click(field);
    await user.paste("comprar pan");
    const submit = screen.getByRole("button", { name: "Anotarlo" });
    expect(submit).toHaveAccessibleDescription(
      "Queda en tus pendientes: «Comprar pan», sin fecha.",
    );
    await user.click(submit);
    expect(await screen.findByText("«Comprar pan» ya está en tus pendientes.")).toBeVisible();
    expect(bodiesOf("/v1/tasks")).toEqual([{ title: "Comprar pan" }]);
    expect(bodiesOf("/v1/reminders")).toEqual([]);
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

  it.each([
    "pagar la luz",
    "pagar la luz mañana",
  ])("si no se pudo anotar «%s», sigue ahí", async (text) => {
    const { user, field } = await reachFirstThing();
    http.post.mockRejectedValue(new Error("boom"));
    await user.click(field);
    await user.paste(text);
    await user.click(screen.getByRole("button", { name: "Anotarlo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No pude anotarlo.");
    expect(field).toHaveValue(text);
  });
});
