import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BillingMe } from "@ynara/shared-schemas";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useUserStore } from "@/stores/user";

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
const { VosPlanGroup } = await import("./VosPlanGroup");

const UNTIL = "2027-01-16T12:00:00Z";
const FREE: BillingMe = {
  plan: "free",
  premium_until: null,
  billing_enabled: true,
  price_ars: 6900,
  subscription: null,
  usage: { chat_percent: 37, voice_minutes_used: 4, voice_minutes_limit: 30 },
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
  usage: { chat_percent: 12, voice_minutes_used: 4, voice_minutes_limit: 90 },
};

function renderGroup(email = "mateo@ynara.app") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

beforeEach(() => {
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
    expect(screen.getByText("Uso de hoy").nextElementSibling?.textContent).toBe(
      "Usaste 37\u00a0% del chat y 4 de 30\u00a0min de voz.",
    );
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
    expect(within(sheet).getByText(/^El triple de chat/).textContent).toBe(
      "El triple de chat y 90\u00a0min de voz por día. Las mismas funciones que el plan gratuito.",
    );
    expect(within(sheet).getByText("$6.900")).toBeInTheDocument();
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
    expect(screen.getByText("Se renueva el 13/1 por $6.900.")).toBeInTheDocument();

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

  it("si no llega el plan, lo dice y deja reintentar", async () => {
    get.mockRejectedValue(new ApiError(500, null));
    renderGroup();
    expect(await screen.findByText("No pude traer tu plan.")).toBeInTheDocument();
    expect(screen.queryByText("Plan", { selector: "span" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeInTheDocument();
  });
});
