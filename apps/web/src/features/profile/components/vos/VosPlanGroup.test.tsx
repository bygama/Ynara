import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BillingMe } from "@ynara/shared-schemas";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useUserStore } from "@/stores/user";

const flags = vi.hoisted(() => ({ paidPlan: true }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));
const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get, post },
}));
const back = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ back, push: vi.fn(), replace: vi.fn() }),
}));
const openCheckout = vi.hoisted(() => vi.fn());
vi.mock("@/features/billing/checkout", () => ({ openCheckout }));

const { ApiError } = await import("@ynara/core/api");
const { qk } = await import("@ynara/core/query-keys");
const { VosPlanGroup } = await import("./VosPlanGroup");

const UNTIL = "2027-01-16T12:00:00Z";
const FREE: BillingMe = {
  plan: "free",
  premium_until: null,
  billing_enabled: true,
  price_ars: 8500,
  subscription: null,
  usage: { chat_percent: 37, voice_percent: 13, voice_minutes_used: 4, voice_minutes_limit: 30 },
  premium_usage: { chat_multiplier: 3, voice_minutes_limit: 90 },
};
const PREMIUM: BillingMe = {
  ...FREE,
  plan: "premium",
  premium_until: UNTIL,
  subscription: {
    status: "authorized",
    next_payment_date: "2027-01-13T12:00:00Z",
    cancelled: false,
  },
  usage: { chat_percent: 12, voice_percent: 4, voice_minutes_used: 4, voice_minutes_limit: 90 },
};

function renderGroup(email = "mateo@ynara.app", cached?: BillingMe) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cached) client.setQueryData(qk.billing.me(), cached);
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <VosPlanGroup accountEmail={email} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** El aviso (el kit lo repite en una región `sr-only` para el lector de pantalla). */
const toast = async (text: string) => (await screen.findAllByText(text))[0];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

/** El medidor, con su aviso si lo tiene. */
const meter = (name: string) => screen.findByRole("meter", { name });

beforeEach(() => {
  flags.paidPlan = true;
  get.mockReset().mockResolvedValue(FREE);
  post.mockReset();
  openCheckout.mockReset();
  back.mockReset();
  useUserStore.setState({ token: "tok" });
  window.history.replaceState(null, "", "/tu");
});

afterEach(() => {
  useUserStore.setState({ token: null });
});

describe("VosPlanGroup", () => {
  it("el gratuito: el plan, el uso de hoy y «Pasar a Premium»", async () => {
    renderGroup();
    expect(await screen.findByText("Gratuito")).toBeInTheDocument();
    const usage = screen.getByRole("group", { name: "Uso de hoy" });
    expect(usage).toHaveAttribute("data-plan", "free");
    const chat = within(usage).getByRole("meter", { name: "Chat" });
    expect(chat).toHaveAttribute("aria-valuenow", "37");
    expect(chat).toHaveAttribute("aria-valuetext", "37\u00a0%");
    const voice = within(usage).getByRole("meter", { name: "Voz" });
    expect(voice).toHaveAttribute("aria-valuenow", "13");
    expect(voice).toHaveAttribute("aria-valuetext", "13\u00a0%");
    // Lo mismo se ve escrito.
    expect(usage).toHaveTextContent("Chat37 %Voz13 %");
    expect(
      within(usage).getByText("Vuelve a cero a la medianoche, hora de Argentina."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pasar a Premium" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Darme de baja" })).toBeNull();
    expect(get).toHaveBeenCalledWith("/v1/billing/me");
  });

  it("el paywall dice lo que es, con el mail de la cuenta, y lleva a pagar", async () => {
    post.mockResolvedValue({ init_point: "https://www.mercadopago.com.ar/subscriptions/x" });
    const user = userEvent.setup();
    renderGroup();
    await user.click(await screen.findByRole("button", { name: "Pasar a Premium" }));

    const sheet = await screen.findByRole("dialog", { name: "Premium" });
    const rows = within(within(sheet).getByRole("table")).getAllByRole("row");
    expect(rows.map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
      ["", "Gratuito", "Premium"],
      ["Chat por día", "Lo normal", "El triple"],
      ["Voz por día", "30\u00a0min", "90\u00a0min"],
      ["Agenda, memoria y modos", "Los mismos en los dos"],
    ]);
    expect(within(sheet).getByText("$8.500")).toBeInTheDocument();
    const field = within(sheet).getByLabelText("Mail de Mercado Pago");
    expect(field).toHaveValue("mateo@ynara.app");
    expect(field).toHaveAccessibleDescription(
      "Tiene que ser el de la cuenta de Mercado Pago con la que vas a pagar.",
    );

    await user.clear(field);
    await user.type(field, "pagos@ejemplo.com");
    await user.click(within(sheet).getByRole("button", { name: "Ir a Mercado Pago" }));
    await waitFor(() =>
      expect(openCheckout).toHaveBeenCalledWith("https://www.mercadopago.com.ar/subscriptions/x"),
    );
    expect(post).toHaveBeenCalledWith("/v1/billing/checkout", { payer_email: "pagos@ejemplo.com" });
  });

  it("un mail mal escrito no sale y un fallo se dice en el campo", async () => {
    post.mockRejectedValue(
      new ApiError(409, { detail: { code: "subscription_active", message: "x" } }),
    );
    const user = userEvent.setup();
    renderGroup();
    await user.click(await screen.findByRole("button", { name: "Pasar a Premium" }));
    const sheet = await screen.findByRole("dialog", { name: "Premium" });
    const field = within(sheet).getByLabelText("Mail de Mercado Pago");

    await user.clear(field);
    await user.type(field, "pagos");
    await user.click(within(sheet).getByRole("button", { name: "Ir a Mercado Pago" }));
    expect(await within(sheet).findByText("Revisá el mail.")).toHaveAttribute("role", "alert");
    expect(post).not.toHaveBeenCalled();

    await user.type(field, "@ejemplo.com");
    await user.click(within(sheet).getByRole("button", { name: "Ir a Mercado Pago" }));
    expect(await within(sheet).findByText("Ya tenés una suscripción activa.")).toHaveAttribute(
      "role",
      "alert",
    );
    expect(openCheckout).not.toHaveBeenCalled();
  });

  it("con el cobro apagado, el paywall no tiene botón de pago", async () => {
    get.mockResolvedValue({ ...FREE, billing_enabled: false });
    const user = userEvent.setup();
    renderGroup();
    await user.click(await screen.findByRole("button", { name: "Ver Premium" }));
    const sheet = await screen.findByRole("dialog", { name: "Premium" });
    expect(within(sheet).getByText("Todavía no se puede pagar Premium.")).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Ir a Mercado Pago" })).toBeNull();
    expect(within(sheet).queryByLabelText("Mail de Mercado Pago")).toBeNull();
  });

  it("Premium con suscripción: la baja es un toque y una confirmación", async () => {
    get.mockResolvedValue(PREMIUM);
    post.mockResolvedValue("");
    const user = userEvent.setup();
    renderGroup();
    expect(await screen.findByText("Premium")).toBeInTheDocument();
    expect(screen.getByText("Se renueva el 13/1 por $8.500.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Darme de baja" }));
    const confirm = await screen.findByRole("alertdialog", { name: "¿Darte de baja de Premium?" });
    expect(confirm).toHaveAccessibleDescription(
      "No se te cobra más. Seguís con Premium hasta el 16/1.",
    );
    expect(post).not.toHaveBeenCalled();

    expect(within(confirm).getByRole("button", { name: "No, seguir" })).toBeInTheDocument();

    // Después de la baja, el servidor la confirma.
    get.mockResolvedValue({
      ...PREMIUM,
      subscription: { status: "cancelled", next_payment_date: null, cancelled: true },
    });
    await user.click(within(confirm).getByRole("button", { name: "Darme de baja" }));
    expect(post).toHaveBeenCalledWith("/v1/billing/cancel");
    // La fila dice la baja (una sola vez) y el foco va a ella: el botón se fue.
    const done = await screen.findByText("Te diste de baja. Seguís con Premium hasta el 16/1.");
    // Lo cambió un toque: lo anuncia el foco, no una región viva (no se lee dos veces).
    expect(done).not.toHaveAttribute("aria-live");
    await waitFor(() => expect(screen.getByRole("group", { name: "Premium" })).toHaveFocus());
    expect(within(screen.getByRole("group", { name: "Premium" })).queryByRole("button")).toBeNull();
  });

  it("una suscripción pausada se puede dar de baja aunque el plan sea el gratuito", async () => {
    get.mockResolvedValue({
      ...FREE,
      subscription: { status: "paused", next_payment_date: null, cancelled: false },
    });
    renderGroup();
    expect(
      await screen.findByText("Tenés una suscripción pausada en Mercado Pago."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Darme de baja" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pasar a Premium" })).toBeNull();
  });

  it("con el cobro apagado, una suscripción viva igual se puede dar de baja", async () => {
    get.mockResolvedValue({ ...PREMIUM, billing_enabled: false });
    post.mockResolvedValue("");
    const user = userEvent.setup();
    renderGroup();
    await user.click(await screen.findByRole("button", { name: "Darme de baja" }));
    const confirm = await screen.findByRole("alertdialog", { name: "¿Darte de baja de Premium?" });
    await user.click(within(confirm).getByRole("button", { name: "Darme de baja" }));
    expect(post).toHaveBeenCalledWith("/v1/billing/cancel");
  });

  it("Premium dado a mano: la fecha y ninguna acción", async () => {
    get.mockResolvedValue({ ...PREMIUM, subscription: null });
    renderGroup();
    expect(await screen.findByText("Hasta el 16/1.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Darme de baja" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pasar a Premium" })).toBeNull();
  });

  it("la vuelta del pago pregunta a Mercado Pago, lo dice y limpia la dirección", async () => {
    window.history.replaceState(null, "", "/tu?plan=vuelta&preapproval_id=abc");
    post.mockResolvedValue(PREMIUM);
    renderGroup();
    expect(await toast("Listo, ya tenés Premium.")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/v1/billing/sync");
    expect(window.location.search).toBe("");
    expect(await screen.findByText("Premium")).toBeInTheDocument();
  });

  it("la vuelta sin el pago confirmado lo dice como es", async () => {
    window.history.replaceState(null, "", "/tu?plan=vuelta");
    post.mockResolvedValue({
      ...FREE,
      subscription: { status: "pending", next_payment_date: null, cancelled: false },
    });
    renderGroup();
    expect(
      await screen.findByText("Mercado Pago todavía no confirmó el pago."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pasar a Premium" })).toBeInTheDocument();
  });

  it("?plan=premium (el enlace del tope) abre el paywall y, al cerrarlo, vuelve atrás", async () => {
    window.history.pushState(null, "", "/tu?plan=premium&desde=tope");
    const user = userEvent.setup();
    renderGroup();
    const sheet = await screen.findByRole("dialog", { name: "Premium" });
    expect(window.location.search).toBe("");
    await user.click(within(sheet).getByRole("button", { name: "Cerrar" }));
    expect(back).toHaveBeenCalledOnce();
  });

  it("?plan=premium desde afuera abre el paywall y al cerrarlo se queda en Vos", async () => {
    window.history.pushState(null, "", "/tu?plan=premium");
    const user = userEvent.setup();
    renderGroup();
    const sheet = await screen.findByRole("dialog", { name: "Premium" });
    await user.click(within(sheet).getByRole("button", { name: "Cerrar" }));
    expect(back).not.toHaveBeenCalled();
  });

  it.each([
    [0, null],
    [79, null],
    [80, "Te queda poco por hoy."],
    [100, "Llegaste al tope de hoy."],
  ])("el medidor del chat en %i %%", async (percent, notice) => {
    get.mockResolvedValue({ ...FREE, usage: { ...FREE.usage, chat_percent: percent } });
    renderGroup();
    const chat = await meter("Chat");
    const value = `${percent}\u00a0%`;
    expect(chat).toHaveAttribute("aria-valuetext", notice ? `${value}. ${notice}` : value);
    expect(chat.firstElementChild).toHaveStyle({ width: `${percent}%` });
    // El aviso se lee, no solo se ve en la barra.
    if (notice) expect(screen.getByText(notice)).toBeInTheDocument();
    else expect(screen.queryByText(/por hoy|tope de hoy/)).toBeNull();
  });

  it("el medidor de la voz avisa por su cuenta", async () => {
    get.mockResolvedValue({ ...FREE, usage: { ...FREE.usage, voice_percent: 100 } });
    renderGroup();
    const voice = await meter("Voz");
    expect(voice).toHaveAttribute("aria-valuetext", "100\u00a0%. Llegaste al tope de hoy.");
    expect(screen.getByRole("meter", { name: "Chat" })).toHaveAttribute(
      "aria-valuetext",
      "37\u00a0%",
    );
  });

  it("Premium lleva su diamante y las barras de su color", async () => {
    get.mockResolvedValue(PREMIUM);
    renderGroup();
    const name = await screen.findByText("Premium");
    expect(name.querySelector(".y-vos-premium-dot")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("group", { name: "Uso de hoy" })).toHaveAttribute(
      "data-plan",
      "premium",
    );
    expect(await meter("Voz")).toHaveAttribute("aria-valuetext", "4\u00a0%");
  });

  it("al entrar pide el uso una sola vez", async () => {
    renderGroup();
    await meter("Chat");
    expect(get).toHaveBeenCalledOnce();
  });

  it("al volver a entrar enseguida, el uso guardado se vuelve a pedir", async () => {
    get.mockResolvedValue({ ...FREE, usage: { ...FREE.usage, chat_percent: 52 } });
    renderGroup(undefined, FREE);
    // Lo guardado se ve mientras llega lo nuevo.
    expect(await meter("Chat")).toHaveAttribute("aria-valuenow", "37");
    await waitFor(() =>
      expect(screen.getByRole("meter", { name: "Chat" })).toHaveAttribute("aria-valuenow", "52"),
    );
    expect(get).toHaveBeenCalledOnce();
  });

  it("si no llega el plan, lo dice y deja reintentar", async () => {
    get.mockRejectedValue(new ApiError(500, null));
    renderGroup();
    expect(await screen.findByText("No pude traer tu plan.")).toBeInTheDocument();
    expect(screen.queryByText("Plan", { selector: "span" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeInTheDocument();
  });
});

describe("VosPlanGroup con el plan pago apagado (producción)", () => {
  beforeEach(() => {
    flags.paidPlan = false;
  });

  it("el plan y el uso se ven, sin nada que ofrezca pagar", async () => {
    get.mockResolvedValue({ ...FREE, billing_enabled: false });
    renderGroup();
    expect(await screen.findByText("Gratuito")).toBeInTheDocument();
    expect(await meter("Chat")).toBeInTheDocument();
    expect(await meter("Voz")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Premium/)).toBeNull();
  });

  it.each(["premium&desde=tope", "vuelta"])("?plan=%s no hace nada", async (param) => {
    window.history.replaceState(null, "", `/tu?plan=${param}`);
    renderGroup();
    await meter("Chat");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("una suscripción viva igual se puede dar de baja", async () => {
    get.mockResolvedValue({ ...PREMIUM, billing_enabled: false });
    post.mockResolvedValue("");
    const user = userEvent.setup();
    renderGroup();
    await user.click(await screen.findByRole("button", { name: "Darme de baja" }));
    const confirm = await screen.findByRole("alertdialog", { name: "¿Darte de baja de Premium?" });
    await user.click(within(confirm).getByRole("button", { name: "Darme de baja" }));
    expect(post).toHaveBeenCalledWith("/v1/billing/cancel");
  });
});
