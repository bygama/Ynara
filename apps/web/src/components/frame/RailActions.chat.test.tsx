import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useUserStore } from "@/stores/user";

vi.mock("next/navigation", () => ({
  usePathname: () => "/chat/s1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/hooks/useSmoothScroll", () => ({ useSmoothScroll: () => {} }));
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: { get: () => new Promise(() => {}) },
}));
vi.mock("@/features/profile/api", () => ({
  useMe: () => ({ data: undefined }),
  useUpdatePreferences: () => ({ mutateAsync: vi.fn() }),
}));

const { FrameShell } = await import("./FrameShell");
const { ChatHead } = await import("@/features/chat/v2/ChatHead");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
  useUserStore.setState({ displayName: "Mateo" });
});

function renderChat(title: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FrameShell>
        <ChatHead title={title} sessionId={title ? "s1" : undefined} />
      </FrameShell>
    </QueryClientProvider>,
  );
}

describe("Chat en el riel (ChatHead dentro del marco)", () => {
  it("con una charla abierta, el riel lleva «Nueva charla» y «Charlas»", () => {
    renderChat("Una charla");
    const group = screen.getByRole("group", { name: "Acciones de Chat" });
    const nueva = within(group).getByRole("link", { name: "Nueva charla" });
    expect(nueva).toHaveAttribute("href", "/chat");
    expect(nueva).not.toHaveAttribute("aria-current");
    expect(within(group).getByRole("button", { name: "Charlas" })).toBeInTheDocument();
  });

  it("los de la cabecera llevan la clase que los oculta en el marco (siguen para el celular)", () => {
    renderChat("Una charla");
    const group = screen.getByRole("group", { name: "Acciones de Chat" });
    const head = screen
      .getAllByRole("button", { name: "Charlas" })
      .filter((b) => !group.contains(b));
    expect(head).toHaveLength(1);
    expect(head[0]).toHaveClass("y-chat-in-rail");
    // El parlante no se mueve: queda en la cabecera, sin la clase.
    expect(screen.getByRole("button", { name: "Leer las respuestas en voz alta" })).not.toHaveClass(
      "y-chat-in-rail",
    );
  });

  it("el acceso del riel abre la única hoja de charlas", () => {
    renderChat("Una charla");
    expect(document.querySelectorAll("dialog[open]")).toHaveLength(0);
    const group = screen.getByRole("group", { name: "Acciones de Chat" });
    fireEvent.click(within(group).getByRole("button", { name: "Charlas" }));
    const open = document.querySelectorAll("dialog[open]");
    expect(open).toHaveLength(1);
    expect(within(open[0] as HTMLElement).getByText("Charlas")).toBeInTheDocument();
  });

  it("una charla guardada que todavía carga (sin título) no marca «Nueva charla»", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FrameShell>
          <ChatHead title={null} sessionId="s1" />
        </FrameShell>
      </QueryClientProvider>,
    );
    const group = screen.getByRole("group", { name: "Acciones de Chat" });
    expect(within(group).getByRole("link", { name: "Nueva charla" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("la cabecera usa el mismo ícono de historial que el riel", () => {
    renderChat("Una charla");
    const [head, rail] = screen
      .getAllByRole("button", { name: "Charlas" })
      .map((b) => b.querySelector("svg")?.innerHTML);
    expect(head).toBe(rail);
  });

  it("en el inicio del chat, «Nueva charla» dice que ya estás ahí", () => {
    renderChat(null);
    const group = screen.getByRole("group", { name: "Acciones de Chat" });
    expect(within(group).getByRole("link", { name: "Nueva charla" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
