import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShowReasoningStore } from "@/stores/showReasoning";
import type { ChatUiMessage } from "../store";
import { MessageBubble } from "./MessageBubble";

function userMsg(over: Partial<ChatUiMessage> = {}): ChatUiMessage {
  return { id: "m1", role: "user", text: "hola", status: "done", ...over };
}

describe("MessageBubble", () => {
  // El toggle display-only es un store persistido: reseteamos entre casos para
  // que el default (OFF) sea determinista, sin depender de residuo en localStorage.
  beforeEach(() => {
    useShowReasoningStore.getState().reset();
    localStorage.clear();
  });

  afterEach(() => {
    useShowReasoningStore.getState().reset();
    localStorage.clear();
  });

  it("renderiza el mensaje del usuario como texto plano", () => {
    render(<MessageBubble message={userMsg({ text: "qué onda **negrita**" })} mode="vida" />);
    // Texto plano: los asteriscos quedan literales (no markdown en user).
    expect(screen.getByText("qué onda **negrita**")).toBeInTheDocument();
  });

  it("renderiza la respuesta del assistant con markdown sanitizado", () => {
    render(
      <MessageBubble
        message={userMsg({ role: "assistant", text: "esto es **fuerte**" })}
        mode="estudio"
      />,
    );
    // react-markdown convierte **fuerte** en <strong>.
    const strong = screen.getByText("fuerte");
    expect(strong.tagName).toBe("STRONG");
  });

  it("un turno que falló termina en calma: la pregunta queda y debajo, el fallo y «Reintentar»", async () => {
    const onRetry = vi.fn();
    const failed = userMsg({ status: "error", errorCode: "LlmTimeoutError" });
    render(<MessageBubble message={failed} mode="vida" onRetry={onRetry} failure={failed} />);
    expect(screen.getByText("hola")).toBeInTheDocument();
    expect(screen.getByText("Me colgué un segundo, ¿lo reintentás?")).toBeInTheDocument();
    // No es una alerta: el anuncio lo hace la región viva de la lista.
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("error sin código conocido cae al copy genérico", () => {
    const failed = userMsg({ status: "error" });
    render(<MessageBubble message={failed} mode="vida" failure={failed} />);
    expect(screen.getByText("Algo falló de mi lado. Probá de nuevo.")).toBeInTheDocument();
  });

  it("si el turno siguió en un parcial, la pregunta no dice el fallo (lo dice el parcial)", () => {
    render(<MessageBubble message={userMsg({ status: "error" })} mode="vida" onRetry={vi.fn()} />);
    expect(screen.getByText("hola")).toBeInTheDocument();
    expect(screen.queryByTestId("turn-failure")).toBeNull();
  });

  it("un parcial que falló se ve entero, con el fallo en lugar del pie", () => {
    render(
      <MessageBubble
        message={userMsg({ id: "a1", role: "assistant", status: "error", text: "Tenés dos" })}
        mode="vida"
        onRetry={vi.fn()}
        failure={{ errorCode: undefined }}
        latest
      />,
    );
    expect(screen.getByText(/Tenés dos/)).toBeInTheDocument();
    expect(screen.getByText("Algo falló de mi lado. Probá de nuevo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Copiar la respuesta" })).toBeNull();
  });

  it("con reasoning + toggle ON, la cabecera despliega el razonamiento", async () => {
    useShowReasoningStore.getState().setEnabled(true);
    const user = userEvent.setup();
    render(
      <MessageBubble
        message={userMsg({ role: "assistant", text: "respuesta", reasoning: "pensé esto" })}
        mode="estudio"
      />,
    );
    const toggle = screen.getByRole("button", { name: "Cómo lo pensé" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("pensé esto")).toBeVisible();
  });

  it("oculta el colapsable con el toggle OFF aunque haya reasoning", () => {
    // store default OFF (reseteado en beforeEach)
    render(
      <MessageBubble
        message={userMsg({ role: "assistant", text: "respuesta", reasoning: "pensé esto" })}
        mode="estudio"
      />,
    );
    expect(screen.queryByTestId("turn-head")).toBeNull();
  });

  it("no muestra el colapsable sin reasoning aunque el toggle esté ON", () => {
    useShowReasoningStore.getState().setEnabled(true);
    render(
      <MessageBubble message={userMsg({ role: "assistant", text: "respuesta" })} mode="estudio" />,
    );
    expect(screen.queryByTestId("turn-head")).toBeNull();
  });

  it("los links del markdown abren en pestaña nueva con rel seguro", () => {
    render(
      <MessageBubble
        message={userMsg({ role: "assistant", text: "[Ynara](https://ynara.app)" })}
        mode="vida"
      />,
    );
    const link = screen.getByRole("link", { name: "Ynara" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("un turno degradado muestra el copy honesto de 'IA no disponible'", () => {
    render(
      <MessageBubble
        message={userMsg({ role: "assistant", status: "degraded", text: "" })}
        mode="vida"
      />,
    );
    expect(screen.getByText(/la ia no está disponible ahora mismo/i)).toBeInTheDocument();
  });

  it("el estado degradado es calmo, NO el alert rojo de error", () => {
    render(
      <MessageBubble
        message={userMsg({ role: "assistant", status: "degraded", text: "" })}
        mode="vida"
      />,
    );
    // Bubble plano (sin role=alert): no es un fallo del turno. El anuncio a
    // lectores lo hace la región viva persistente de MessageList, no el bubble.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/la ia no está disponible ahora mismo/i)).toBeInTheDocument();
  });

  it("el estado degradado descarta el texto enlatado del backend", () => {
    // Aun si por lo que sea llegara texto enlatado, NO se muestra: el store lo
    // limpia y el bubble renderiza solo el copy honesto.
    render(
      <MessageBubble
        message={userMsg({
          role: "assistant",
          status: "degraded",
          text: "Estoy con un problema tecnico, proba en un ratito.",
        })}
        mode="vida"
      />,
    );
    expect(screen.queryByText(/problema tecnico/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  describe("pie de la respuesta", () => {
    it("copia la respuesta y lo confirma", async () => {
      const user = userEvent.setup();
      render(
        <MessageBubble
          message={userMsg({ role: "assistant", text: "la respuesta" })}
          mode="vida"
          latest
        />,
      );
      await user.click(screen.getByRole("button", { name: "Copiar la respuesta" }));
      expect(await navigator.clipboard.readText()).toBe("la respuesta");
      expect(screen.getByRole("button", { name: "Copiado" })).toBeInTheDocument();
    });

    it("mientras la respuesta llega, el pie guarda su lugar pero no se puede tocar", () => {
      render(
        <MessageBubble
          message={userMsg({ role: "assistant", status: "streaming", text: "llegan" })}
          mode="vida"
          latest
        />,
      );
      expect(screen.queryByRole("button", { name: "Copiar la respuesta" })).toBeNull();
      const copy = screen.getByRole("button", { name: "Copiar la respuesta", hidden: true });
      expect(copy.closest("[inert]")).not.toBeNull();
    });

    it("antes del primer token, la cabecera guarda su línea y el pie ya guarda su lugar", () => {
      render(
        <MessageBubble
          message={userMsg({ role: "assistant", status: "streaming", text: "" })}
          mode="vida"
          latest
        />,
      );
      expect(screen.getByTestId("turn-head")).toBeInTheDocument();
      // La cabecera no es una región viva: la única es la de la lista.
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.queryByRole("button", { name: "Copiar la respuesta" })).toBeNull();
      const copy = screen.getByRole("button", { name: "Copiar la respuesta", hidden: true });
      expect(copy.closest("[inert]")).not.toBeNull();
    });

    it("con texto ya escrito, una tool que arranca vuelve la cabecera a su verbo", async () => {
      render(
        <MessageBubble
          message={userMsg({
            role: "assistant",
            status: "streaming",
            text: "Dale, lo agendo",
            activity: { kind: "step", tool: "calendar.create_event", at: Date.now() },
          })}
          mode="productividad"
          latest
        />,
      );
      expect(await screen.findByText("Agendando")).toBeInTheDocument();
      expect(screen.queryByText("Escribiendo")).toBeNull();
    });

    it("una respuesta del historial se dibuja entera, sin cabecera ni palabras entrando", () => {
      const { container } = render(
        <MessageBubble
          message={userMsg({ role: "assistant", status: "done", text: "Ya está **listo**." })}
          mode="vida"
        />,
      );
      expect(screen.queryByTestId("turn-head")).toBeNull();
      expect(screen.getByText("listo").tagName).toBe("STRONG");
      expect(container.querySelector(".ynara-word")).toBeNull();
    });

    it("una respuesta detenida lo dice en el pie", () => {
      render(
        <MessageBubble
          message={userMsg({ role: "assistant", status: "canceled", text: "a medias" })}
          mode="vida"
        />,
      );
      expect(screen.getByText("Respuesta detenida")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Copiar la respuesta" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Seguir" })).toBeNull();
    });

    it("irse de la pantalla no es detenerla: dice «Respuesta incompleta»", () => {
      render(
        <MessageBubble
          message={userMsg({
            role: "assistant",
            status: "canceled",
            text: "a medias",
            leftScreen: true,
          })}
          mode="vida"
        />,
      );
      expect(screen.getByText("Respuesta incompleta")).toBeInTheDocument();
      expect(screen.queryByText("Respuesta detenida")).toBeNull();
    });

    it("la última respuesta detenida ofrece «Seguir»", async () => {
      const onContinue = vi.fn();
      render(
        <MessageBubble
          message={userMsg({ role: "assistant", status: "canceled", text: "a medias" })}
          mode="vida"
          latest
          onContinue={onContinue}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: "Seguir" }));
      expect(onContinue).toHaveBeenCalledOnce();
    });

    it("una acción hecha se cuenta en una frase debajo de la respuesta", () => {
      render(
        <MessageBubble
          message={userMsg({
            role: "assistant",
            text: "Listo.",
            actions: [
              {
                id: "a",
                name: "memory.write",
                arguments: { content: "Me gusta Kubrick" },
                result: { status: "ok" },
              },
            ],
          })}
          mode="memoria"
        />,
      );
      expect(screen.getByText("Guardado en tu memoria: «Me gusta Kubrick».")).toBeInTheDocument();
    });

    it("las acciones que llegan mientras el texto se revela ya ocupan su lugar, invisibles", () => {
      const { container } = render(
        <MessageBubble
          message={userMsg({
            role: "assistant",
            status: "streaming",
            text: "Listo.",
            actions: [{ id: "a", name: "memory.write", arguments: {}, result: { status: "ok" } }],
          })}
          mode="memoria"
        />,
      );
      expect(container.querySelector('ul[aria-label="Acciones que hizo Ynara"]')).toHaveClass(
        "invisible",
      );
    });
  });

  it("el mensaje de la persona va en un contenedor liviano, sin el color del modo", () => {
    render(<MessageBubble message={userMsg({ text: "hola" })} mode="bienestar" />);
    const bubble = screen.getByText("hola").parentElement as HTMLElement;
    expect(bubble).toHaveClass("bg-[var(--color-bg-soft)]");
    // Sobre el lienzo el relleno no alcanza: el filete marca el borde.
    expect(bubble).toHaveClass("border", "border-[var(--color-border)]");
    expect(bubble.getAttribute("style") ?? "").not.toMatch(/mode|color-mix/);
  });

  it("«Reintentar» tiene toque de 44 px en pantallas táctiles", () => {
    const failed = userMsg({ status: "error" });
    render(<MessageBubble message={failed} mode="vida" onRetry={vi.fn()} failure={failed} />);
    expect(screen.getByRole("button", { name: "Reintentar" })).toHaveClass("h-11");
  });

  describe("429 con Retry-After", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("«Reintentar (12 s)» cuenta hacia atrás apagado y se prende en cero", () => {
      const failed = userMsg({
        status: "error",
        errorCode: "rate_limited",
        retryAt: Date.now() + 12_000,
      });
      render(<MessageBubble message={failed} mode="vida" onRetry={vi.fn()} failure={failed} />);
      expect(screen.getByText("Necesito un momento antes de seguir.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Reintentar (12 s)" })).toBeDisabled();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("button", { name: "Reintentar (11 s)" })).toBeDisabled();
      // Un tic por segundo: cada uno re-programa el siguiente al dibujar.
      for (let i = 0; i < 11; i++) {
        act(() => {
          vi.advanceTimersByTime(1000);
        });
      }
      expect(screen.getByRole("button", { name: "Reintentar" })).toBeEnabled();
    });
  });
});
