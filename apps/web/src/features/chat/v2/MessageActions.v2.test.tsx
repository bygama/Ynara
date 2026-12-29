import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureApi } from "@ynara/core/api";
import { qk } from "@ynara/core/query-keys";
import type { Action } from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import type { PushState } from "@/features/push/state";

vi.mock("@/lib/features", () => ({
  FEATURES: { avisos: false, checkin: false, paidPlan: false, newDesign: true },
}));
const push = vi.hoisted(() => ({
  state: "off" as PushState,
  toggle: vi.fn(async (_on: boolean) => {
    push.state = "on";
    return "on";
  }),
  reminders: true,
}));
vi.mock("@/features/push/usePush", () => ({
  usePush: () => ({ state: push.state, permission: "default", pending: null, toggle: push.toggle }),
}));
vi.mock("@/features/profile/api", () => ({
  useMe: () => ({ data: { preferences: { notify_reminders: push.reminders } } }),
}));

const { MessageActions } = await import("../components/MessageActions");

const EVENT = "3f0c1a52-8a5e-4a34-9d1b-6d1f0a2b3c4d";

function action(
  name: string,
  result: Action["result"] = { id: EVENT },
  args: Action["arguments"] = { title: "Dentista" },
): Action {
  return { id: name, name, arguments: args, result };
}

function show(actions: Action[], props: { latest?: boolean; touchedLater?: Set<string> } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MessageActions actions={actions} latest {...props} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  push.state = "off";
  push.reminders = true;
  push.toggle.mockClear();
});
afterEach(() =>
  configureApi({
    baseUrl: "http://localhost:8080",
    getToken: () => null,
    fetchImpl: (input, init) => fetch(input, init),
  }),
);

describe("«Ver» en una tarjeta de acción", () => {
  it.each<[string, string, Action["result"]]>([
    ["calendar.create_event", `/agenda?evento=${EVENT}`, { id: EVENT }],
    ["calendar.update_event", `/agenda?evento=${EVENT}`, { id: EVENT, changed: true }],
    ["task.create_task", `/hoy?pendiente=${EVENT}`, { id: EVENT }],
    ["memory.add", "/memoria", { status: "ok" }],
  ])("%s lleva a %s", (name, href, result) => {
    show([action(name, result)]);
    expect(screen.getByRole("link", { name: /^Ver/ })).toHaveAttribute("href", href);
  });

  it("un recuerdo cambiado se abre por su id, sin su contenido en la dirección", () => {
    show([action("memory.update", { id: EVENT, content: "Vivo en Rosario" }, {})]);
    const href = screen.getByRole("link", { name: "Ver" }).getAttribute("href");
    expect(href).toContain(EVENT);
    expect(href).not.toMatch(/Rosario/);
  });

  it.each<[string, Action]>([
    ["lo que borró", action("calendar.delete_event", { deleted: { id: EVENT } })],
    ["lo que falló", action("calendar.create_event", { error: { code: "e", message: "m" } })],
    ["un recordatorio, que no tiene pantalla", action("reminder.set")],
  ])("%s no lo ofrece", (_, done) => {
    show([done]);
    expect(screen.queryByRole("link", { name: /^Ver/ })).toBeNull();
  });

  it("si la charla lo cambió después, tampoco", () => {
    show([action("calendar.create_event")], { touchedLater: new Set([EVENT]) });
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("la memoria en pausa", () => {
  it.each(["memory.add", "memory.update"])("%s lo dice y lleva a reactivarla", (name) => {
    show([action(name, { error: { code: "memory_paused", message: "m" } })]);
    const row = screen.getByText("No se guardó: tu memoria está en pausa.").closest("li");
    expect(row).not.toHaveClass("is-failed");
    expect(screen.getByRole("link", { name: "Reactivar la memoria en Vos" })).toHaveAttribute(
      "href",
      "/tu",
    );
  });

  it("otro error de la memoria sigue siendo un error", () => {
    show([action("memory.add", { error: { code: "e", message: "m" } })]);
    expect(screen.getByText("No se pudo guardar en tu memoria.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("un recordatorio que este dispositivo no va a avisar", () => {
  const NO_PUSH = "Este dispositivo no te va a avisar: los avisos están apagados.";

  it("lo dice y los prende en el mismo toque", async () => {
    show([action("reminder.set")]);
    expect(screen.getByText(NO_PUSH)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Prender avisos" }));
    expect(push.toggle).toHaveBeenCalledWith(true);
    // El botón se fue: el foco queda en la frase, que dice cómo quedó.
    expect(await screen.findByText("Listo, te aviso a la hora.")).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Prender avisos" })).toBeNull();
  });

  it("con los avisos bloqueados explica cómo, sin un botón que no puede", () => {
    push.state = "denied";
    show([action("reminder.set")]);
    expect(screen.getByText(/Se permiten desde los ajustes del sitio/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prender avisos" })).toBeNull();
  });

  it("con el tipo apagado en la cuenta, lleva a Vos", () => {
    push.state = "on";
    push.reminders = false;
    show([action("reminder.set")]);
    expect(screen.getByRole("link", { name: "Abrir Vos" })).toHaveAttribute("href", "/tu");
  });

  it.each<PushState>(["on", "loading", "error"])("con el estado «%s» no dice nada", (state) => {
    push.state = state;
    show([action("reminder.set")]);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("en una respuesta anterior, ni por un evento, tampoco", () => {
    show([action("reminder.set")], { latest: false });
    expect(screen.queryByText(NO_PUSH)).toBeNull();
  });
});

describe("«Deshacer»", () => {
  it("un recordatorio también refresca la lista de recordatorios", async () => {
    configureApi({
      baseUrl: "http://api.test",
      getToken: () => null,
      fetchImpl: vi.fn(async () => new Response(null, { status: 204 })),
    });
    const client = show([action("reminder.set", { id: EVENT, created: true })]);
    client.setQueryData(qk.reminders.all(), []);
    await userEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    await waitFor(() => expect(client.getQueryState(qk.reminders.all())?.isInvalidated).toBe(true));
    // Lo que se deshizo ya no va a avisar: el aviso se va con él.
    expect(screen.queryByRole("button", { name: "Prender avisos" })).toBeNull();
  });
});
