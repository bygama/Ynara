import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";

let mockPathname = "/hoy";
const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push, replace }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// Lenis tiene sus propios tests (useSmoothScroll.test) y en jsdom no hay ResizeObserver.
vi.mock("@/hooks/useSmoothScroll", () => ({ useSmoothScroll: () => {} }));
const net = vi.hoisted(() => ({ online: true }));
vi.mock("@/hooks/useOnline", () => ({ useOnline: () => net.online }));
// La red no se toca.
vi.mock("@ynara/core/api", () => ({
  api: { get: () => new Promise(() => {}) },
}));

const { FrameShell } = await import("./FrameShell");
const { FrameSlot } = await import("./FrameSlot");
const { RailActions } = await import("./RailActions");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  mockPathname = "/hoy";
  net.online = true;
  push.mockReset();
  useUserStore.setState({ displayName: "Mateo" });
  useActiveModeStore.setState({ mode: "estudio", auto: false });
});

afterEach(() => {
  useActiveModeStore.getState().reset();
  delete document.documentElement.dataset.mode;
});

function renderShell(children: ReactNode = <p>Contenido de la sección</p>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FrameShell>{children}</FrameShell>
    </QueryClientProvider>,
  );
}

describe("FrameShell — estructura y foco", () => {
  it("tiene un solo <main id='contenido'> con la sección adentro", () => {
    renderShell();
    const mains = screen.getAllByRole("main");
    expect(mains).toHaveLength(1);
    expect(mains[0]).toHaveAttribute("id", "contenido");
    expect(
      within(mains[0] as HTMLElement).getByText("Contenido de la sección"),
    ).toBeInTheDocument();
  });

  it("el primer foco es «Saltar al contenido», que apunta al <main>", () => {
    const { container } = renderShell();
    const first = container.querySelector("a, button");
    expect(first).toHaveTextContent("Saltar al contenido");
    expect(first).toHaveAttribute("href", "#contenido");
  });

  it("marca la sección actual en el riel y en la barra inferior", () => {
    mockPathname = "/agenda";
    renderShell();
    const navs = screen.getAllByRole("navigation", { name: "Principal" });
    expect(navs).toHaveLength(2);
    for (const nav of navs) {
      const current = nav.querySelectorAll('[aria-current="page"]');
      expect(current).toHaveLength(1);
      expect(current[0]).toHaveAttribute("href", "/agenda");
    }
  });

  it("Memoria queda marcada en sus rutas hijas; /buscar ya no es de Memoria", () => {
    mockPathname = "/memoria/abc";
    const { unmount } = renderShell();
    const rail = screen.getAllByRole("navigation", { name: "Principal" })[0] as HTMLElement;
    expect(rail.querySelector('[aria-current="page"]')).toHaveAttribute("href", "/memoria");
    unmount();
    mockPathname = "/buscar";
    renderShell();
    const again = screen.getAllByRole("navigation", { name: "Principal" })[0] as HTMLElement;
    expect(again.querySelector('[aria-current="page"]')).toBeNull();
  });

  it("la sección personal se llama «Vos» y lleva la inicial", () => {
    mockPathname = "/tu";
    renderShell();
    const vos = screen.getByRole("link", { name: "Vos: cuenta y ajustes" });
    expect(vos).toHaveAttribute("href", "/tu");
    expect(vos).toHaveAttribute("aria-current", "page");
    expect(vos).toHaveTextContent("M");
  });

  it("el diamante de la muesca y el de la barra abren la voz (con nombre)", () => {
    renderShell();
    expect(screen.getAllByRole("button", { name: "Hablar con Ynara" })).toHaveLength(2);
  });
});

describe("FrameShell — modo", () => {
  it("escribe el modo activo en <html data-mode> (tiñe --mode y --tint)", () => {
    renderShell();
    expect(document.documentElement.dataset.mode).toBe("estudio");
    act(() => {
      useActiveModeStore.getState().setMode("bienestar");
    });
    expect(document.documentElement.dataset.mode).toBe("bienestar");
  });

  it("el campo global lleva el selector de modo y abre un chat al enviar", () => {
    renderShell();
    expect(
      screen.getByRole("button", { name: /Modo Estudio, elegido por vos/ }),
    ).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "Decile algo a Ynara" });
    fireEvent.change(input, { target: { value: "Recordame llamar a Sofi" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/chat\//));
  });

  it("«Recordame…» abre Productividad aunque se esté en otro modo; lo demás, el modo elegido", () => {
    renderShell();
    const input = screen.getByRole("textbox", { name: "Decile algo a Ynara" });
    const send = (value: string) => {
      push.mockClear();
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(input.closest("form") as HTMLFormElement);
      const id = String(push.mock.calls[0]?.[0]).replace("/chat/", "");
      return useChatStore.getState().sessions[id]?.mode;
    };
    expect(send("Recordame llamar a Sofi")).toBe("productividad");
    expect(send("Explicame las derivadas")).toBe("estudio");
  });

  it("la muesca dice qué hace con la ayuda del kit, no con `title`", async () => {
    const { container } = renderShell();
    expect(container.querySelector(":is(.y-notch-btn, .y-ask)[title]")).toBeNull();
    fireEvent.pointerOver(container.querySelector(".y-notch-btn") as Element);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Hablar con Ynara");
  });

  it("el campo global es una zona de la página, con nombre", () => {
    renderShell();
    const zone = screen.getByRole("form", { name: "Pedirle algo a Ynara" });
    expect(within(zone).getByRole("textbox", { name: "Decile algo a Ynara" })).toBeInTheDocument();
  });

  it("sin conexión lo dice arriba de cualquier sección, menos en Chat, que ya lo dice", () => {
    const { container, unmount } = renderShell();
    expect(container.querySelector(".y-offline")).toBeNull();
    unmount();

    net.online = false;
    const { unmount: leave } = renderShell();
    expect(screen.getByText("Sin conexión. Ves lo último que traje.")).toBeInTheDocument();
    leave();

    mockPathname = "/chat/abc";
    renderShell();
    expect(screen.queryByText(/^Sin conexión/)).toBeNull();
  });

  it("en Chat no hay campo global ni rincón (el compositor es del chat)", () => {
    mockPathname = "/chat/abc";
    const { container } = renderShell();
    expect(screen.queryByRole("textbox", { name: "Decile algo a Ynara" })).not.toBeInTheDocument();
    expect(container.querySelector(".y-panel")).not.toHaveClass("has-corner");
    expect(container.querySelector(".y-panel")).toHaveAttribute("data-route", "chat");
  });
});

describe("FrameShell — huecos", () => {
  it("sin FrameSlot, el rincón, la pila y el abanico muestran el ejemplo neutro", () => {
    const { container } = renderShell();
    expect(container.querySelector(".y-panel")).toHaveClass("has-corner");
    expect(screen.getByRole("region", { name: "Pedile a Ynara" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Para empezar" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Atajos" })).toBeInTheDocument();
  });

  it("una sección llena el rincón con FrameSlot y el ejemplo neutro se va", () => {
    renderShell(
      <FrameSlot name="corner">
        <p>Mi rincón</p>
      </FrameSlot>,
    );
    const corner = document.querySelector(".y-corner-in") as HTMLElement;
    expect(within(corner).getByText("Mi rincón")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Pedile a Ynara" })).not.toBeInTheDocument();
  });

  it("FrameSlot con null saca el rincón (el panel queda entero)", () => {
    const { container } = renderShell(<FrameSlot name="corner">{null}</FrameSlot>);
    expect(container.querySelector(".y-panel")).not.toHaveClass("has-corner");
  });

  it("al desmontarse la sección, el hueco vuelve al ejemplo neutro", () => {
    const client = new QueryClient();
    const ui = (slot: boolean) => (
      <QueryClientProvider client={client}>
        <FrameShell>{slot ? <FrameSlot name="fan">{null}</FrameSlot> : <p>Otra</p>}</FrameShell>
      </QueryClientProvider>
    );
    const { rerender, container } = render(ui(true));
    expect(container.querySelector(".y-fan-slot")).toHaveAttribute("data-empty");
    rerender(ui(false));
    expect(container.querySelector(".y-fan-slot")).not.toHaveAttribute("data-empty");
  });
});

describe("FrameShell — accesos de la sección en el riel", () => {
  it("sin RailActions el grupo del riel queda vacío y no se dibuja", () => {
    const { container } = renderShell();
    const group = container.querySelector(".y-rail-acts");
    expect(group).toHaveAttribute("data-empty");
    expect(group?.querySelector("a, button")).toBeNull();
  });

  it("los accesos van en el riel, con el nombre de la sección, fuera de la navegación", () => {
    mockPathname = "/chat";
    const open = vi.fn();
    renderShell(
      <RailActions
        actions={[
          {
            id: "nueva",
            label: "Nueva charla",
            icon: "nuevo",
            href: "/chat",
            current: true,
            shortcut: "Ctrl N",
          },
          {
            id: "historial",
            label: "Charlas",
            icon: "historial",
            dialog: true,
            onClick: open,
          },
        ]}
      />,
    );
    const group = screen.getByRole("group", { name: "Acciones de Chat" });
    expect(group).not.toHaveAttribute("data-empty");
    expect(group.closest("aside")).toHaveClass("y-rail");
    const nueva = within(group).getByRole("link", { name: "Nueva charla" });
    expect(nueva).toHaveAttribute("href", "/chat");
    expect(nueva).toHaveAttribute("aria-current", "page");
    // El nombre se ve en la etiqueta del riel (oculta al lector) y no en un `title`.
    expect(nueva).not.toHaveAttribute("title");
    const tip = nueva.querySelector(".y-rail-tip");
    expect(tip).toHaveTextContent("Nueva charla");
    expect(tip?.querySelector("kbd")).toHaveTextContent("Ctrl N");
    expect(tip).toHaveAttribute("aria-hidden", "true");
    const historial = within(group).getByRole("button", { name: "Charlas" });
    expect(historial).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(historial);
    expect(open).toHaveBeenCalledTimes(1);
    // La píldora de secciones sigue con una sola marcada (el marcador y la muesca la buscan ahí).
    const rail = screen.getAllByRole("navigation", { name: "Principal" })[0] as HTMLElement;
    expect(rail.contains(nueva)).toBe(false);
    const current = rail.querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute("href", "/chat");
  });

  it("un acceso sin hoja ni lugar no anuncia ninguno de los dos", () => {
    renderShell(
      <RailActions
        actions={[{ id: "p", label: "Sumar un pendiente", icon: "nuevo", onClick: () => {} }]}
      />,
    );
    const button = screen.getByRole("button", { name: "Sumar un pendiente" });
    expect(button).not.toHaveAttribute("aria-haspopup");
    expect(button).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("group", { name: "Acciones de Hoy" })).toContainElement(button);
  });

  it("al irse la pantalla, sus accesos se van con ella", () => {
    const client = new QueryClient();
    const ui = (acts: boolean) => (
      <QueryClientProvider client={client}>
        <FrameShell>
          {acts ? (
            <RailActions
              actions={[{ id: "e", label: "Nuevo evento", icon: "nuevo", onClick: () => {} }]}
            />
          ) : (
            <p>Otra</p>
          )}
        </FrameShell>
      </QueryClientProvider>
    );
    const { rerender, container } = render(ui(true));
    expect(screen.getByRole("button", { name: "Nuevo evento" })).toBeInTheDocument();
    rerender(ui(false));
    expect(screen.queryByRole("button", { name: "Nuevo evento" })).not.toBeInTheDocument();
    expect(container.querySelector(".y-rail-acts")).toHaveAttribute("data-empty");
  });

  it("fuera del marco (la app de siempre) no dibuja nada", () => {
    const { container } = render(
      <RailActions
        actions={[{ id: "e", label: "Nuevo evento", icon: "nuevo", onClick: () => {} }]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("FrameShell — etiquetas del riel", () => {
  it("cada control del riel lleva su etiqueta oculta al lector y ninguno lleva `title`", () => {
    const { container } = renderShell();
    const rail = container.querySelector(".y-rail") as HTMLElement;
    const controls = rail.querySelectorAll(".y-rail-nav a, .y-rail-find, .y-rail-me");
    expect(controls).toHaveLength(6);
    for (const control of controls) {
      expect(control).not.toHaveAttribute("title");
      const tip = control.querySelector(":scope > .y-rail-tip");
      expect(tip).toHaveAttribute("aria-hidden", "true");
      expect(tip?.textContent).toBeTruthy();
    }
    expect(within(rail).getByRole("link", { name: "Agenda" })).toHaveTextContent("Agenda");
    expect(within(rail).getByRole("link", { name: "Vos: cuenta y ajustes" })).toHaveTextContent(
      "Vos",
    );
  });
});

describe("FrameShell — paleta", () => {
  it("⌘K / Ctrl+K abre la paleta con el foco en el buscador", () => {
    renderShell();
    act(() => {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    });
    const combobox = screen.getByRole("combobox", { name: /Buscar/ });
    expect(combobox).toHaveFocus();
    expect(screen.getByRole("listbox", { name: "Resultados" })).toBeInTheDocument();
  });

  it("openPalette con una búsqueda y la paleta ya abierta, la cambia", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Buscar y atajos" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "hola" } });
    act(() => {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    });
    expect(screen.getByRole("combobox")).toHaveValue("");
    expect(screen.getByRole("combobox")).toHaveFocus();
  });

  it("la lupa de la cabecera también la abre", () => {
    renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Buscar y atajos" }));
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });
});
