import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chatPausedCopy } from "@ynara/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatUiMessage } from "../store";
import { CUT_ANNOUNCEMENT, MessageList, THINKING_ANNOUNCEMENT } from "./MessageList";

/**
 * Contrato de a11y de la lista (PR #9). Las dinámicas reales de scroll
 * (pin-while-streaming, pausa al subir, mostrar/ocultar el botón) dependen del
 * layout, que jsdom no tiene, así que se cubren en e2e; acá verificamos el
 * contrato de la región viva dedicada, `aria-busy`, y que no se roba el foco.
 */

function msg(
  over: Partial<ChatUiMessage> & Pick<ChatUiMessage, "id" | "role" | "status">,
): ChatUiMessage {
  return { text: "", ...over };
}

const user = msg({ id: "u", role: "user", status: "done", text: "hola" });
const noop = (_id: string) => {};

beforeEach(() => {
  // jsdom no implementa scrollTo; el auto-scroll lo invoca al montar/crecer.
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MessageList — a11y del streaming (PR #9)", () => {
  it("el hilo se alcanza con el teclado: es una región con nombre y entra en el Tab", async () => {
    const userKeys = userEvent.setup();
    const messages = [user, msg({ id: "a", role: "assistant", status: "done", text: "lista" })];
    render(<MessageList messages={messages} mode="vida" onRetry={noop} />);

    const thread = screen.getByRole("region", { name: "Conversación" });
    expect(thread).toHaveAttribute("tabindex", "0");
    expect(thread).not.toHaveAttribute("aria-live");
    await userKeys.tab();
    expect(thread).toHaveFocus();
  });

  it("el hilo ancla lo absoluto de adentro: las regiones sr-only no se salen del scroll", () => {
    const messages = [user, msg({ id: "a", role: "assistant", status: "done", text: "lista" })];
    render(<MessageList messages={messages} mode="vida" onRetry={noop} />);

    expect(screen.getByRole("region", { name: "Conversación" })).toHaveClass("relative");
  });

  it("el scroller NO tiene aria-live; la región dedicada sí, con aria-atomic", () => {
    const messages = [
      user,
      msg({ id: "a", role: "assistant", status: "streaming", text: "parci" }),
    ];
    const { container } = render(<MessageList messages={messages} mode="vida" onRetry={noop} />);

    const scroller = container.querySelector("[data-lenis-prevent]");
    expect(scroller).not.toBeNull();
    expect(scroller?.getAttribute("aria-live")).toBeNull();
    expect(scroller).toHaveAttribute("aria-busy", "true");

    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveAttribute("aria-atomic", "true");
    expect(live).toHaveClass("sr-only");
  });

  it("aria-busy es false cuando ningún mensaje está en streaming", () => {
    const messages = [user, msg({ id: "a", role: "assistant", status: "done", text: "lista" })];
    const { container } = render(<MessageList messages={messages} mode="vida" onRetry={noop} />);
    expect(container.querySelector("[data-lenis-prevent]")).toHaveAttribute("aria-busy", "false");
  });

  it("no anuncia el parcial mientras streamea; anuncia el final UNA vez al cerrar en done", async () => {
    const streaming = [
      user,
      msg({ id: "a", role: "assistant", status: "streaming", text: "respuesta parcial" }),
    ];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);

    // Mientras streamea, la región viva está vacía (no spamea el parcial).
    expect(screen.getByRole("status").textContent).toBe("");

    // Cierra en done -> ahora sí anuncia el texto final (clear-then-set en rAF).
    const done = [
      user,
      msg({ id: "a", role: "assistant", status: "done", text: "respuesta final" }),
    ];
    rerender(<MessageList messages={done} mode="vida" onRetry={noop} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("respuesta final"));
  });

  it("dos respuestas seguidas (texto distinto) se anuncian cada una", async () => {
    const a1done = [user, msg({ id: "a1", role: "assistant", status: "done", text: "primera" })];
    const { rerender } = render(<MessageList messages={a1done} mode="vida" onRetry={noop} />);
    // a1 ya estaba "done" al montar -> adoptado sin anunciar.
    expect(screen.getByRole("status").textContent).toBe("");

    // Llega y cierra un segundo turno -> se anuncia su texto.
    const u2 = msg({ id: "u2", role: "user", status: "done", text: "otra" });
    const a2done = [
      ...a1done,
      u2,
      msg({ id: "a2", role: "assistant", status: "done", text: "segunda" }),
    ];
    rerender(<MessageList messages={a2done} mode="vida" onRetry={noop} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("segunda"));
  });

  it("dos respuestas IDÉNTICAS seguidas re-anuncian (remonta el live-region)", async () => {
    // Turno 1 cierra con "igual".
    const s1 = [user, msg({ id: "a1", role: "assistant", status: "streaming", text: "" })];
    const { rerender } = render(<MessageList messages={s1} mode="vida" onRetry={noop} />);
    const d1 = [user, msg({ id: "a1", role: "assistant", status: "done", text: "igual" })];
    rerender(<MessageList messages={d1} mode="vida" onRetry={noop} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("igual"));
    const firstNode = screen.getByRole("status");

    // Turno 2 con texto IDÉNTICO. El live-region se REMONTA (key nueva por cada
    // "done") para que el lector re-anuncie aunque el string no cambió: un nodo
    // aria-live nuevo ⇒ nuevo anuncio, sin el viejo truco "" → rAF → text.
    const u2 = msg({ id: "u2", role: "user", status: "done", text: "x" });
    const s2 = [...d1, u2, msg({ id: "a2", role: "assistant", status: "streaming", text: "" })];
    rerender(<MessageList messages={s2} mode="vida" onRetry={noop} />);
    const d2 = [...d1, u2, msg({ id: "a2", role: "assistant", status: "done", text: "igual" })];
    rerender(<MessageList messages={d2} mode="vida" onRetry={noop} />);

    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("igual"));
    // Re-anuncio = nodo remontado (no el mismo nodo con texto repetido, que el
    // lector ignoraría por aria-atomic sin cambio de string).
    expect(screen.getByRole("status")).not.toBe(firstNode);
  });

  it("un turno degradado (IA no disponible) se anuncia en la región viva con el copy honesto", async () => {
    const streaming = [
      user,
      msg({ id: "a", role: "assistant", status: "streaming", text: "Estoy con un problema" }),
    ];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);
    expect(screen.getByRole("status").textContent).toBe("");

    // El turno cierra "degraded": el store ya vació el texto enlatado, así que la
    // región persistente anuncia el copy honesto (no el enlatado, no vacío).
    const degraded = [user, msg({ id: "a", role: "assistant", status: "degraded", text: "" })];
    rerender(<MessageList messages={degraded} mode="vida" onRetry={noop} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(chatPausedCopy()));
  });

  it("un mensaje cancelado NO se anuncia en la región viva", async () => {
    const streaming = [
      user,
      msg({ id: "a", role: "assistant", status: "streaming", text: "parci" }),
    ];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);

    const canceled = [user, msg({ id: "a", role: "assistant", status: "canceled", text: "parci" })];
    rerender(<MessageList messages={canceled} mode="vida" onRetry={noop} />);
    // Un frame por si hubiera un re-anuncio pendiente; no debe haberlo.
    await new Promise((r) => requestAnimationFrame(r));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("un turno que falló se dice una vez, en calma, por la misma región", async () => {
    const streaming = [user, msg({ id: "a", role: "assistant", status: "streaming", text: "" })];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);
    const failed = [msg({ id: "u", role: "user", status: "error", text: "hola" })];
    rerender(<MessageList messages={failed} mode="vida" onRetry={noop} />);

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Algo falló de mi lado. Probá de nuevo.",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("el límite del día se anuncia con la hora, igual que la línea", async () => {
    const streaming = [user, msg({ id: "a", role: "assistant", status: "streaming", text: "" })];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);
    const reopensAt = new Date(2026, 11, 9, 0, 0).getTime();
    const limited = msg({
      id: "u",
      role: "user",
      status: "error",
      text: "hola",
      errorCode: "daily_limit_reached",
      retryAt: reopensAt,
    });
    rerender(<MessageList messages={[limited]} mode="vida" onRetry={noop} />);

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Llegaste al límite de hoy. Podés seguir desde las 00:00.",
      ),
    );
  });

  it("un fallo viejo que queda último no se vuelve a decir", () => {
    const old = msg({ id: "u0", role: "user", status: "error", text: "antes" });
    const failed = msg({ id: "u1", role: "user", status: "error", text: "después" });
    const { rerender } = render(
      <MessageList messages={[old, failed]} mode="vida" onRetry={noop} />,
    );
    // Se reintenta la última: mientras sale, el fallo viejo es el último en error.
    rerender(
      <MessageList messages={[old, { ...failed, status: "sending" }]} mode="vida" onRetry={noop} />,
    );
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("una pregunta detenida por la persona no se anuncia como fallo", () => {
    const streaming = [user, msg({ id: "a", role: "assistant", status: "streaming", text: "" })];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);
    rerender(
      <MessageList
        messages={[{ ...user, status: "error", errorCode: "stopped" }]}
        mode="vida"
        onRetry={noop}
      />,
    );
    expect(screen.getByRole("status").textContent).not.toMatch(/falló|Detenida/);
  });

  it("no anuncia el historial ya presente al montar (no relee al abrir la conversación)", () => {
    const history = [
      user,
      msg({ id: "a", role: "assistant", status: "done", text: "vieja respuesta" }),
    ];
    render(<MessageList messages={history} mode="vida" onRetry={noop} />);
    // El assistant ya estaba "done" al montar -> se adopta sin anunciarlo.
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("no roba el foco al cerrar el stream", () => {
    const streaming = [
      user,
      msg({ id: "a", role: "assistant", status: "streaming", text: "parci" }),
    ];
    const { rerender } = render(<MessageList messages={streaming} mode="vida" onRetry={noop} />);
    const before = document.activeElement;

    const done = [user, msg({ id: "a", role: "assistant", status: "done", text: "lista" })];
    rerender(<MessageList messages={done} mode="vida" onRetry={noop} />);
    expect(document.activeElement).toBe(before);
  });

  it("el arranque de un turno se anuncia una vez por la misma región, sin una segunda", async () => {
    const before = [user, msg({ id: "a0", role: "assistant", status: "done", text: "antes" })];
    const { rerender } = render(
      <MessageList messages={before} mode="vida" onRetry={noop} isStreaming />,
    );
    const u2 = msg({ id: "u2", role: "user", status: "done", text: "otra" });
    const waiting = [...before, u2, msg({ id: "a", role: "assistant", status: "streaming" })];
    rerender(<MessageList messages={waiting} mode="vida" onRetry={noop} isStreaming />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(THINKING_ANNOUNCEMENT));

    const done = [
      ...before,
      u2,
      msg({ id: "a", role: "assistant", status: "done", text: "lista" }),
    ];
    rerender(<MessageList messages={done} mode="vida" onRetry={noop} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("lista"));
  });

  it("al montar con un turno que ya estaba pensando, no lo anuncia", () => {
    const waiting = [user, msg({ id: "a", role: "assistant", status: "streaming" })];
    render(<MessageList messages={waiting} mode="vida" onRetry={noop} isStreaming />);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("conversación vacía: muestra el empty state, sin scroller ni región viva", () => {
    const { container } = render(<MessageList messages={[]} mode="vida" onRetry={noop} />);
    expect(container.querySelector("[data-lenis-prevent]")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("MessageList — con una toma de voz en curso", () => {
  it("los prompts sugeridos no se pueden tocar (la toma no se pierde)", () => {
    render(<MessageList messages={[]} mode="vida" onRetry={noop} onSend={vi.fn()} sendDisabled />);
    const chips = screen.getAllByRole("button");
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) expect(chip).toBeDisabled();
  });

  it("el reintento de un mensaje con error queda deshabilitado", () => {
    const failed = msg({ id: "u", role: "user", status: "error", text: "hola" });
    const { rerender } = render(
      <MessageList messages={[failed]} mode="vida" onRetry={noop} sendDisabled />,
    );
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeDisabled();

    rerender(<MessageList messages={[failed]} mode="vida" onRetry={noop} />);
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeEnabled();
  });
});

describe("MessageList — acciones del turno", () => {
  const thread = [
    user,
    msg({ id: "a1", role: "assistant", status: "done", text: "vieja" }),
    msg({ id: "u2", role: "user", status: "done", text: "otra" }),
    msg({ id: "a2", role: "assistant", status: "done", text: "nueva", finishReason: "length" }),
  ];

  it("una respuesta cortada por largo ofrece seguir, no repetir, y lo anuncia", () => {
    const onRegenerate = vi.fn();
    const onContinue = vi.fn();
    render(
      <MessageList
        messages={thread}
        mode="vida"
        onRetry={noop}
        onRegenerate={onRegenerate}
        onContinue={onContinue}
      />,
    );

    expect(screen.queryByRole("button", { name: "Repetir" })).toBeNull();
    expect(screen.getByText("Respuesta cortada")).toBeInTheDocument();
    screen.getByRole("button", { name: "Seguir" }).click();
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onRegenerate).not.toHaveBeenCalled();
  });

  it("solo la última respuesta se repite", () => {
    const whole = thread.map((m) => (m.id === "a2" ? { ...m, finishReason: "stop" } : m));
    const onRegenerate = vi.fn();
    render(<MessageList messages={whole} mode="vida" onRetry={noop} onRegenerate={onRegenerate} />);
    const repeat = screen.getAllByRole("button", { name: "Repetir" });
    expect(repeat).toHaveLength(1);
    repeat[0]?.click();
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });

  it("una respuesta que escribió algo no se repite: repetirla lo volvería a hacer (#632)", () => {
    const deleted = msg({
      id: "a",
      role: "assistant",
      status: "done",
      text: "Listo, lo borré.",
      steps: [
        { tool: "calendar.list_events", status: "done" },
        { tool: "calendar.delete_event", status: "done" },
      ],
      actions: [
        {
          id: "c1",
          name: "calendar.list_events",
          arguments: {},
          result: { events: [] },
        },
        {
          id: "c2",
          name: "calendar.delete_event",
          arguments: { event_id: "e1", confirmed: true },
          result: { deleted: { id: "e1", title: "Dentista" } },
        },
      ],
    });
    render(
      <MessageList
        messages={[user, deleted]}
        mode="productividad"
        onRetry={noop}
        onRegenerate={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Repetir" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Repetir de otra forma" })).toBeNull();
  });

  it("con solo los pasos guardados (sin acciones), una escritura también saca «Repetir»", () => {
    const stepsOnly = msg({
      id: "a",
      role: "assistant",
      status: "done",
      text: "Listo.",
      steps: [{ tool: "calendar.create_event", status: "done" }],
    });
    render(
      <MessageList
        messages={[user, stepsOnly]}
        mode="productividad"
        onRetry={noop}
        onRegenerate={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Repetir" })).toBeNull();
  });

  it("sin pasos ni acciones guardados, la respuesta se repite", () => {
    render(
      <MessageList
        messages={[user, msg({ id: "a", role: "assistant", status: "done", text: "Hola." })]}
        mode="productividad"
        onRetry={noop}
        onRegenerate={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Repetir" })).toBeInTheDocument();
  });

  it("no se edita una pregunta si su respuesta, o una posterior, escribió algo (#632)", async () => {
    const wrote = (id: string) =>
      msg({
        id,
        role: "assistant",
        status: "done",
        text: "Agendado.",
        actions: [
          {
            id: `c-${id}`,
            name: "calendar.create_event",
            arguments: { title: "Café" },
            result: { id: "e1", created: true },
          },
        ],
      });
    render(
      <MessageList
        messages={[
          msg({ id: "u1", role: "user", status: "done", text: "hola" }),
          msg({ id: "a1", role: "assistant", status: "done", text: "Hola." }),
          msg({ id: "u2", role: "user", status: "done", text: "café a las 5" }),
          wrote("a2"),
          msg({ id: "u3", role: "user", status: "done", text: "gracias" }),
          msg({ id: "a3", role: "assistant", status: "done", text: "De nada." }),
        ]}
        mode="productividad"
        onRetry={noop}
        onEdit={vi.fn()}
      />,
    );
    // Editar «hola» o «café a las 5» descartaría el turno que agendó y lo volvería
    // a correr; «gracias» viene después y se edita.
    const edits = screen.getAllByRole("button", { name: "Editar" });
    expect(edits).toHaveLength(1);
    await userEvent.setup().click(edits[0] as HTMLElement);
    expect(screen.getByRole("textbox", { name: "Editá tu pregunta" })).toHaveValue("gracias");
  });

  it("una respuesta que solo miró, o cuyo pedido esperó confirmación, se repite", () => {
    const looked = msg({
      id: "a",
      role: "assistant",
      status: "done",
      text: "Mañana tenés dentista.",
      steps: [{ tool: "calendar.list_events", status: "done" }],
      actions: [
        { id: "c1", name: "calendar.list_events", arguments: {}, result: { events: [] } },
        {
          id: "c2",
          name: "calendar.delete_event",
          arguments: { event_id: "e1" },
          result: { status: "confirmation_required", target: { id: "e1" } },
        },
      ],
    });
    render(
      <MessageList
        messages={[user, looked]}
        mode="productividad"
        onRetry={noop}
        onRegenerate={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Repetir" })).toBeInTheDocument();
  });

  it("«Deshacer» se va de una fila cuando una respuesta posterior tocó lo mismo", () => {
    const created = (id: string, eventId: string, title: string): ChatUiMessage =>
      msg({
        id,
        role: "assistant",
        status: "done",
        text: "Agendado.",
        actions: [
          {
            id: `c-${id}`,
            name: "calendar.create_event",
            arguments: { title },
            result: { id: eventId, title, created: true },
          },
        ],
      });
    const moved = msg({
      id: "a3",
      role: "assistant",
      status: "done",
      text: "Movido.",
      actions: [
        {
          id: "c-a3",
          name: "calendar.update_event",
          arguments: { event_id: "e1", start_at: "2026-05-21T15:00:00Z" },
          result: { id: "e1", title: "Dentista", changed: true },
        },
      ],
    });
    render(
      <MessageList
        messages={[
          user,
          created("a1", "e1", "Dentista"),
          msg({ id: "u2", role: "user", status: "done", text: "y el café" }),
          created("a2", "e2", "Café"),
          msg({ id: "u3", role: "user", status: "done", text: "mové el dentista" }),
          moved,
        ]}
        mode="productividad"
        onRetry={noop}
      />,
    );
    // Solo queda el del café: el dentista lo movió una respuesta posterior.
    const undo = screen.getAllByRole("button", { name: "Deshacer" });
    expect(undo).toHaveLength(1);
    expect(undo[0]?.closest("li")).toHaveTextContent("Café");
  });

  it("la región viva dice que la respuesta quedó cortada", () => {
    const { rerender } = render(
      <MessageList messages={thread.slice(0, 3)} mode="vida" onRetry={noop} />,
    );
    rerender(<MessageList messages={thread} mode="vida" onRetry={noop} />);
    expect(screen.getByRole("status")).toHaveTextContent(`nueva ${CUT_ANNOUNCEMENT}`);
  });

  it("una respuesta que cerró entera no ofrece seguir", () => {
    const whole = [user, msg({ id: "a", role: "assistant", status: "done", text: "ok" })];
    render(
      <MessageList
        messages={whole}
        mode="vida"
        onRetry={noop}
        onRegenerate={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Repetir" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Seguir" })).toBeNull();
  });

  it("una respuesta detenida no se repite: se sigue", () => {
    const canceled = [user, msg({ id: "a", role: "assistant", status: "canceled", text: "me" })];
    const onContinue = vi.fn();
    render(
      <MessageList
        messages={canceled}
        mode="vida"
        onRetry={noop}
        onRegenerate={vi.fn()}
        onContinue={onContinue}
      />,
    );
    expect(screen.queryByRole("button", { name: "Repetir" })).toBeNull();
    screen.getByRole("button", { name: "Seguir" }).click();
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("un turno que falló con parcial termina debajo del parcial y reintenta su pregunta", () => {
    const onRetry = vi.fn();
    const thread = [
      msg({ id: "u", role: "user", status: "error", text: "hola" }),
      msg({ id: "a", role: "assistant", status: "error", text: "Empecé a" }),
    ];
    render(<MessageList messages={thread} mode="vida" onRetry={onRetry} />);

    // Una sola línea de fallo, la del final del turno.
    expect(screen.getAllByTestId("turn-failure")).toHaveLength(1);
    expect(screen.getByText("hola")).toBeInTheDocument();
    screen.getByRole("button", { name: "Reintentar" }).click();
    expect(onRetry).toHaveBeenCalledWith("u");
  });

  it("cada pregunta se edita con su id; con una toma de voz en curso, las acciones esperan", () => {
    const onEdit = vi.fn();
    const { rerender } = render(
      <MessageList
        messages={thread}
        mode="vida"
        onRetry={noop}
        onRegenerate={vi.fn()}
        onEdit={onEdit}
      />,
    );
    expect(screen.getAllByRole("button", { name: "Editar" })).toHaveLength(2);

    rerender(
      <MessageList
        messages={thread}
        mode="vida"
        onRetry={noop}
        onRegenerate={vi.fn()}
        onEdit={onEdit}
        onContinue={vi.fn()}
        sendDisabled
      />,
    );
    for (const edit of screen.getAllByRole("button", { name: "Editar" })) {
      expect(edit).toHaveAttribute("aria-disabled", "true");
      expect(edit).toHaveAccessibleDescription("Esperá a que termine la toma de voz.");
    }
    expect(screen.getByRole("button", { name: "Seguir" })).toBeDisabled();
  });
});

describe("MessageList — al mandar", () => {
  /** El hilo con métricas a mano (jsdom no tiene layout) y la persona arriba. */
  function scrolledUp(container: HTMLElement, height: { value: number }) {
    const scroller = container.querySelector<HTMLElement>("[data-thread]");
    if (!scroller) throw new Error("sin hilo");
    Object.defineProperty(scroller, "scrollHeight", { get: () => height.value });
    Object.defineProperty(scroller, "clientHeight", { value: 100 });
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event("scroll"));
    return scroller;
  }

  it.each<[string, ChatUiMessage[]]>([
    [
      "una pregunta nueva",
      [
        user,
        msg({ id: "a", role: "assistant", status: "done", text: "ok" }),
        msg({ id: "u2", role: "user", status: "sending", text: "otra" }),
      ],
    ],
    ["repetir (la misma pregunta vuelve a salir)", [{ ...user, status: "sending" }]],
  ])("con la persona arriba, %s baja el hilo al fondo", (_, sent) => {
    const height = { value: 2000 };
    const thread = [user, msg({ id: "a", role: "assistant", status: "done", text: "ok" })];
    const { container, rerender } = render(
      <MessageList messages={thread} mode="vida" onRetry={noop} />,
    );
    const scroller = scrolledUp(container, height);
    const scrollTo = vi.spyOn(scroller, "scrollTo");

    height.value = 2200;
    rerender(<MessageList messages={sent} mode="vida" onRetry={noop} />);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 2200, behavior: "auto" });
  });
});

describe("MessageList — separadores de día", () => {
  it("dice «Ayer» arriba de una charla de ayer y «Hoy» donde sigue hoy", () => {
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    const messages = [
      msg({ id: "u1", role: "user", status: "done", text: "ayer", at: yesterday.getTime() }),
      msg({ id: "a1", role: "assistant", status: "done", text: "dale", at: yesterday.getTime() }),
      msg({ id: "u2", role: "user", status: "done", text: "hoy", at: now.getTime() }),
    ];
    render(<MessageList messages={messages} mode="vida" onRetry={noop} />);

    const precedes = (label: string, text: string) =>
      screen.getByText(label).compareDocumentPosition(screen.getByText(text)) &
      Node.DOCUMENT_POSITION_FOLLOWING;
    expect(precedes("Ayer", "ayer")).toBeTruthy();
    expect(precedes("Hoy", "hoy")).toBeTruthy();
    expect(screen.getAllByText(/^(Ayer|Hoy)$/)).toHaveLength(2);
  });
});
