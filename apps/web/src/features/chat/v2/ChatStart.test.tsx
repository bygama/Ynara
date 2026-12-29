import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useUserStore } from "@/stores/user";
import { clearAllDrafts, saveDraft } from "../drafts";
import { useChatStore } from "../store";
import { ChatStart } from "./ChatStart";
import { greetingText } from "./greeting";
import { FIRST_CHAT_WAIT_MS, useFirstChat } from "./useFirstChat";

const get = vi.hoisted(() => vi.fn());
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get },
}));

beforeEach(() => {
  get.mockReset();
  localStorage.removeItem("ynara.chat.greeted");
  useChatStore.getState().reset();
  useUserStore.setState({ displayName: "", interestedModes: [] });
});

const prompts = () =>
  within(screen.getByRole("list", { name: "Sugerencias para arrancar" }))
    .getAllByRole("button")
    .map((b) => b.querySelector(".y-chat-prompt-text")?.textContent);

describe("greetingText", () => {
  it("propone arrancar por lo que eligió en la bienvenida, sin preguntar sí o no", () => {
    expect(greetingText(["productividad"])).toBe(
      "Para ordenar tu día, arrancá por acá o escribime lo que quieras.",
    );
    expect(greetingText(["productividad", "memoria"])).toBe(
      "Para ordenar tu día o recordar tus cosas, arrancá por acá o escribime lo que quieras.",
    );
    expect(greetingText(["estudio", "bienestar"])).toBe(
      "Para estudiar o bajar un cambio, arrancá por acá o escribime lo que quieras.",
    );
  });

  it("sin modos o con tres o más, la frase corta", () => {
    expect(greetingText([])).toBe("Arrancá por acá o escribime lo que quieras.");
    expect(greetingText(["productividad", "estudio", "vida"])).toBe(
      "Arrancá por acá o escribime lo que quieras.",
    );
  });
});

describe("ChatStart: seguir una charla", () => {
  it("marca la que tiene algo escrito y sin mandar", () => {
    const chat = useChatStore.getState();
    const id = chat.createSession("vida");
    chat.appendUserMessage(id, "Recomendame una serie");
    saveDraft(id, "y una película");
    render(<ChatStart mode="vida" onSuggestion={vi.fn()} firstChat="returning" />);
    expect(screen.getByText(/^Borrador · /)).toBeInTheDocument();
    clearAllDrafts();
  });
});

describe("ChatStart: el saludo de la primera vez", () => {
  it("la primera vez, Ynara saluda con su nombre y lo que eligió, y esas sugerencias van primero", () => {
    useUserStore.setState({ displayName: "Mateo", interestedModes: ["estudio", "vida"] });
    render(<ChatStart mode="productividad" onSuggestion={vi.fn()} firstChat="first" />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Hola, Mateo.");
    expect(screen.queryByText("¿De qué hablamos?")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Para estudiar o charlar de lo cotidiano, arrancá por acá o escribime lo que quieras.",
      ),
    ).toBeInTheDocument();
    expect(prompts().slice(0, 2)).toEqual([
      "Armame un plan de estudio para el parcial",
      "Recomendame una serie para el finde",
    ]);
  });

  it("el saludo entra con su animación una sola vez por dispositivo", () => {
    const first = render(<ChatStart mode="vida" onSuggestion={vi.fn()} firstChat="first" />);
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toHaveClass("y-rise");
    first.unmount();
    render(<ChatStart mode="vida" onSuggestion={vi.fn()} firstChat="first" />);
    expect(screen.getByRole("heading", { level: 1 }).parentElement).not.toHaveClass("y-rise");
  });

  it("sin nombre ni modos, el saludo cae bien", () => {
    render(<ChatStart mode="vida" onSuggestion={vi.fn()} firstChat="first" />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Hola\.$/);
    expect(screen.getByText("Arrancá por acá o escribime lo que quieras.")).toBeInTheDocument();
    // Sin modos elegidos, las del modo en que se está.
    expect(prompts()[0]).toBe("Recomendame una serie para el finde");
  });

  it("con charlas, el inicio de siempre", () => {
    useUserStore.setState({ displayName: "Mateo", interestedModes: ["estudio"] });
    render(<ChatStart mode="productividad" onSuggestion={vi.fn()} firstChat="returning" />);
    expect(screen.getByRole("heading", { level: 1, name: "¿De qué hablamos?" })).toBeVisible();
    expect(screen.queryByText(/Hola/)).not.toBeInTheDocument();
    expect(prompts()[0]).toBe("¿Cómo viene mi día?");
  });

  it("mientras no se sabe, el inicio ocupa su lugar sin verse ni leerse", () => {
    render(<ChatStart mode="productividad" onSuggestion={vi.fn()} firstChat="unknown" />);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});

describe("useFirstChat", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  );

  it("sin charlas acá ni en la cuenta: primera vez", async () => {
    get.mockResolvedValue({ items: [], total: 0 });
    const { result } = renderHook(() => useFirstChat(), { wrapper });
    expect(result.current).toBe("unknown");
    await waitFor(() => expect(result.current).toBe("first"));
    expect(get).toHaveBeenCalledWith("/v1/sessions?limit=1");
  });

  it("con charlas en otro dispositivo, no saluda", async () => {
    get.mockResolvedValue({ items: [], total: 4 });
    const { result } = renderHook(() => useFirstChat(), { wrapper });
    await waitFor(() => expect(result.current).toBe("returning"));
  });

  it("si la cuenta tarda, no espera: queda sin saludo aunque después diga 0", async () => {
    let answer: (v: unknown) => void = () => {};
    get.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => useFirstChat(), { wrapper });
    await waitFor(() => expect(result.current).toBe("returning"), {
      timeout: FIRST_CHAT_WAIT_MS + 1000,
    });
    answer({ items: [], total: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current).toBe("returning");
  });

  it("si la cuenta no responde, no saluda", async () => {
    get.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useFirstChat(), { wrapper });
    await waitFor(() => expect(result.current).toBe("returning"));
  });

  it("una conversación abierta y sin usar no cuenta como charla", async () => {
    useChatStore.getState().createSession("vida");
    get.mockResolvedValue({ items: [], total: 0 });
    const { result } = renderHook(() => useFirstChat(), { wrapper });
    await waitFor(() => expect(result.current).toBe("first"));
  });

  it("con una charla en este dispositivo no pregunta y no saluda", () => {
    const sid = useChatStore.getState().createSession("vida");
    useChatStore.getState().appendUserMessage(sid, "hola");
    const { result } = renderHook(() => useFirstChat(), { wrapper });
    expect(result.current).toBe("returning");
    expect(get).not.toHaveBeenCalled();
  });
});
