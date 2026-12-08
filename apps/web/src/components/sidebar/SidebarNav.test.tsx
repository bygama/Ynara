import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Task } from "@ynara/shared-schemas";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveDraft } from "@/features/chat/drafts";
import { useChatStore } from "@/features/chat/store";
import { qk } from "@/lib/queryKeys";
import { useActiveModeStore } from "@/stores/mode";
import { useSidebarStore } from "@/stores/sidebar";
import { useThemeStore } from "@/stores/theme";
import { useUserStore } from "@/stores/user";

let mockPathname = "/hoy";
const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push, replace }),
}));
// next/link → <a> plano: en jsdom no hace falta el router real.
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// La red no se toca: las tareas de Hoy se siembran en el caché del QueryClient.
vi.mock("@ynara/core/api", () => ({
  api: { get: () => new Promise(() => {}) },
}));
const flags = vi.hoisted(() => ({ avisos: false, checkin: false, paidPlan: false }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

const { SidebarNav } = await import("./SidebarNav");

const task = (id: string, status: Task["status"]): Task => ({
  id,
  title: `Tarea ${id}`,
  status,
  scheduled_at: null,
  duration_min: null,
});

function renderSidebar(tasks?: Task[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (tasks) client.setQueryData(qk.today.tasks(), tasks);
  // `rerender` arma el árbol de nuevo (simula un cambio de ruta) con el mismo cliente.
  const ui = () => (
    <QueryClientProvider client={client}>
      <SidebarNav />
    </QueryClientProvider>
  );
  return { ...render(ui()), ui };
}

/** Siembra conversaciones en el store de chat; `minutesAgo` ordena. */
function seedSessions(list: { id: string; minutesAgo: number; text?: string }[]) {
  const now = Date.now();
  useChatStore.setState({
    sessions: Object.fromEntries(
      list.map((s) => [
        s.id,
        {
          id: s.id,
          mode: "productividad" as const,
          createdAt: now - s.minutesAgo * 60_000,
          updatedAt: now - s.minutesAgo * 60_000,
        },
      ]),
    ),
    messages: Object.fromEntries(
      list.map((s) => [
        s.id,
        s.text
          ? [{ id: `${s.id}-u`, role: "user" as const, text: s.text, status: "done" as const }]
          : [],
      ]),
    ),
  });
}

const nav = () => screen.getByRole("navigation", { name: "Navegación principal" });

beforeEach(() => {
  mockPathname = "/hoy";
  useUserStore.getState().setDisplayName("Ana");
});

afterEach(() => {
  useThemeStore.getState().reset();
  useSidebarStore.setState({ collapsed: false });
  useActiveModeStore.getState().reset();
  useChatStore.getState().reset();
  localStorage.clear();
  flags.avisos = false;
});

describe("SidebarNav · navegación", () => {
  it("es un solo landmark con el lockup y los cuatro destinos, sin Tú", () => {
    mockPathname = "/agenda";
    renderSidebar();
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    const list = within(nav())
      .getAllByRole("list")
      .find((ul) => within(ul).queryByRole("link", { name: "Hoy" })) as HTMLElement;
    const names = within(list)
      .getAllByRole("link")
      .map((a) => a.textContent);
    expect(names).toEqual(["Hoy", "Chat", "Agenda", "Memoria"]);
    expect(screen.getByRole("link", { name: "Ynara — ir a Hoy" })).toHaveAttribute("href", "/hoy");
    expect(screen.getByRole("link", { name: "Agenda" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Tú" })).not.toBeInTheDocument();
  });

  it("Hoy va sin número aunque haya pendientes (ya están en la pantalla de Hoy)", () => {
    renderSidebar([task("1", "pending"), task("2", "pending")]);
    expect(screen.getByRole("link", { name: /^Hoy/ })).toHaveAccessibleName("Hoy");
  });

  it("con el flag de avisos, Avisos es un destino más", () => {
    flags.avisos = true;
    renderSidebar();
    expect(screen.getByRole("link", { name: "Avisos" })).toHaveAttribute("href", "/avisos");
  });

  it("no tiene selector de modo: el pie es solo el perfil", () => {
    renderSidebar();
    expect(screen.queryByRole("button", { name: /^Modo/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("el perfil del pie lleva a /tu y se marca ahí", () => {
    mockPathname = "/tu";
    renderSidebar();
    const profile = screen.getByRole("link", { name: "Ana" });
    expect(profile).toHaveAttribute("href", "/tu");
    expect(profile).toHaveAttribute("aria-current", "page");
  });

  it("ya no tiene el selector de tema (vive en /tu)", () => {
    renderSidebar();
    expect(screen.queryByRole("button", { name: /claro|oscuro/i })).not.toBeInTheDocument();
  });

  it("en Noche monta el lockup mono-light (sin gradiente)", () => {
    useThemeStore.getState().setTheme("dark");
    const { container } = renderSidebar();
    expect(container.innerHTML).toContain("var(--color-marfil");
    expect(container.querySelector("linearGradient")).not.toBeInTheDocument();
  });
});

describe("SidebarNav · nueva conversación y búsqueda", () => {
  it("«Nueva conversación» crea la sesión en el modo activo y la abre", async () => {
    useActiveModeStore.getState().setMode("estudio");
    renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Nueva conversación" }));
    const [session] = Object.values(useChatStore.getState().sessions);
    expect(session?.mode).toBe("estudio");
    expect(push).toHaveBeenCalledWith(`/chat/${session?.id}`);
  });

  it("Buscar lleva a /buscar y anuncia su atajo", () => {
    renderSidebar();
    const search = screen.getByRole("link", { name: "Buscar" });
    expect(search).toHaveAttribute("href", "/buscar");
    expect(search).toHaveAttribute("aria-keyshortcuts", "Control+K");
  });
});

describe("SidebarNav · recientes", () => {
  it("lista las últimas seis con texto, de la más nueva a la más vieja", () => {
    seedSessions([
      { id: "vieja", minutesAgo: 90, text: "Plan de lectura" },
      { id: "vacia", minutesAgo: 1 },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `s${i}`,
        minutesAgo: 10 + i,
        text: `Conversación ${i}`,
      })),
    ]);
    renderSidebar();
    const recents = screen.getByRole("region", { name: "Recientes" });
    const titles = within(recents)
      .getAllByRole("link")
      .map((a) => a.textContent);
    expect(titles).toEqual([0, 1, 2, 3, 4, 5].map((i) => `Conversación ${i}`));
  });

  it("marca la conversación abierta y ahí Chat no compite: un solo aria-current", () => {
    seedSessions([
      { id: "a", minutesAgo: 1, text: "Primera" },
      { id: "b", minutesAgo: 2, text: "Segunda" },
    ]);
    mockPathname = "/chat/b";
    const { container } = renderSidebar();
    expect(screen.getByRole("link", { name: "Segunda" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Primera" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Chat" })).not.toHaveAttribute("aria-current");
    expect(container.querySelectorAll("[aria-current]")).toHaveLength(1);
  });

  it("en el riel (sin Recientes a la vista) la conversación abierta marca Chat", () => {
    useSidebarStore.setState({ collapsed: true });
    seedSessions([{ id: "a", minutesAgo: 1, text: "Primera" }]);
    mockPathname = "/chat/a";
    renderSidebar();
    expect(screen.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");
  });

  it("en /chat no repite la lista: la página ya la muestra", () => {
    seedSessions([{ id: "a", minutesAgo: 1, text: "Primera" }]);
    mockPathname = "/chat";
    renderSidebar();
    expect(screen.queryByRole("region", { name: "Recientes" })).not.toBeInTheDocument();
  });

  it("la conversación abierta sin mensajes se llama «Nueva conversación»", () => {
    seedSessions([{ id: "nueva", minutesAgo: 1 }]);
    mockPathname = "/chat/nueva";
    renderSidebar();
    const recents = screen.getByRole("region", { name: "Recientes" });
    expect(within(recents).getByRole("link", { name: "Nueva conversación" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("sin conversaciones no hay sección", () => {
    renderSidebar();
    expect(screen.queryByRole("region", { name: "Recientes" })).not.toBeInTheDocument();
  });
});

describe("SidebarNav · fijadas, borradores y borrar", () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
    };
  });

  it("las fijadas van arriba, bajo «Fijadas», y no cuentan para las seis", () => {
    seedSessions([
      { id: "fija", minutesAgo: 500, text: "Plan anual" },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `s${i}`,
        minutesAgo: 10 + i,
        text: `Conversación ${i}`,
      })),
    ]);
    useChatStore.getState().setSessionPinned("fija", true);
    renderSidebar();
    const pinned = screen.getByRole("region", { name: "Fijadas" });
    expect(within(pinned).getByRole("heading", { name: "Fijadas" })).toBeVisible();
    expect(within(pinned).getByRole("link", { name: "Plan anual, fijada" })).toBeInTheDocument();
    const recents = screen.getByRole("region", { name: "Recientes" });
    expect(within(recents).getAllByRole("link")).toHaveLength(6);
  });

  it("«Borrador» marca otra conversación con algo sin mandar, no la abierta", () => {
    seedSessions([
      { id: "a", minutesAgo: 1, text: "Abierta" },
      { id: "b", minutesAgo: 2, text: "Otra" },
    ]);
    saveDraft("a", "escribiendo");
    saveDraft("b", "a medias");
    mockPathname = "/chat/a";
    renderSidebar();
    expect(screen.getByRole("link", { name: "Otra, con un borrador" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abierta" })).toBeInTheDocument();
  });

  it("borrar la conversación abierta lleva a /chat y la saca de la lista", async () => {
    const user = userEvent.setup();
    seedSessions([
      { id: "a", minutesAgo: 1, text: "Abierta" },
      { id: "b", minutesAgo: 2, text: "Otra" },
    ]);
    mockPathname = "/chat/a";
    renderSidebar();
    await user.click(screen.getByRole("button", { name: "Opciones de «Abierta»" }));
    const sheet = screen.getByRole("dialog");
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    await user.click(within(sheet).getByRole("button", { name: "Borrar" }));
    expect(replace).toHaveBeenCalledWith("/chat");
    expect(useChatStore.getState().sessions.a).toBeUndefined();
    expect(screen.queryByRole("link", { name: "Abierta" })).toBeNull();
  });
});

describe("SidebarNav · colapsar", () => {
  it("el botón colapsa a riel, persiste y saca Recientes del árbol accesible", async () => {
    seedSessions([{ id: "a", minutesAgo: 1, text: "Primera" }]);
    renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Contraer la barra lateral" }));
    expect(screen.getByRole("button", { name: "Expandir la barra lateral" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("ynara.sidebar") ?? "{}").state).toEqual({
      collapsed: true,
    });
    expect(screen.queryByRole("region", { name: "Recientes" })).not.toBeInTheDocument();
    // Los destinos siguen nombrados en el riel, con su nombre al pasar el mouse.
    expect(screen.getByRole("link", { name: "Agenda" })).toHaveAttribute("title", "Agenda");
    // En el riel la marca es el botón de expandir; el lockup con link no está.
    expect(screen.queryByRole("link", { name: "Ynara — ir a Hoy" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Expandir la barra lateral" }));
    expect(useSidebarStore.getState().collapsed).toBe(false);
    expect(screen.getByRole("link", { name: "Agenda" })).not.toHaveAttribute("title");
  });

  describe("peek", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      useSidebarStore.setState({ collapsed: true });
      seedSessions([{ id: "a", minutesAgo: 1, text: "Primera" }]);
    });
    afterEach(() => vi.useRealTimers());

    const recentsRegion = () => screen.queryByRole("region", { name: "Recientes" });
    const hoverEdge = (ms: number) => {
      fireEvent.pointerEnter(screen.getByTestId("sidebar-edge"), { pointerType: "mouse" });
      act(() => vi.advanceTimersByTime(ms));
    };

    it("se abre tras quedarse 150 ms en el borde, encima y sin expandir", () => {
      renderSidebar();
      hoverEdge(100);
      expect(recentsRegion()).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(60));
      expect(recentsRegion()).toBeInTheDocument();
      expect(useSidebarStore.getState().collapsed).toBe(true);
    });

    it("pasar de largo por el borde no lo abre", () => {
      renderSidebar();
      fireEvent.pointerEnter(screen.getByTestId("sidebar-edge"), { pointerType: "mouse" });
      fireEvent.pointerLeave(screen.getByTestId("sidebar-edge"), { pointerType: "mouse" });
      act(() => vi.advanceTimersByTime(500));
      expect(recentsRegion()).not.toBeInTheDocument();
    });

    it("al salir, conserva el ancho hasta que la capa termina de irse", () => {
      renderSidebar();
      hoverEdge(150);
      fireEvent.pointerLeave(nav());
      act(() => vi.advanceTimersByTime(150));
      // Saliendo: los textos ya se apagaron, pero el nav sigue ancho y con la capa.
      expect(recentsRegion()).not.toBeInTheDocument();
      expect(nav()).toHaveAttribute("data-peek");
      expect(nav()).toHaveClass("w-58");
      fireEvent.transitionEnd(screen.getByTestId("sidebar-peek-surface"), {
        propertyName: "opacity",
      });
      expect(nav()).not.toHaveAttribute("data-peek");
      expect(nav()).toHaveClass("w-14");
    });

    it("si la transición no avisa, igual vuelve al riel", () => {
      renderSidebar();
      hoverEdge(150);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(recentsRegion()).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(300));
      expect(nav()).not.toHaveAttribute("data-peek");
    });

    it("se cierra al navegar", () => {
      const { rerender, ui } = renderSidebar();
      hoverEdge(150);
      expect(recentsRegion()).toBeInTheDocument();
      mockPathname = "/agenda";
      rerender(ui());
      expect(recentsRegion()).not.toBeInTheDocument();
      expect(nav()).not.toHaveAttribute("data-peek");
    });
  });
});

describe("SidebarNav · atajos", () => {
  it("Ctrl+K va a /buscar", () => {
    renderSidebar();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(push).toHaveBeenCalledWith("/buscar");
  });

  it("Ctrl+\\ colapsa y expande por tecla física (ANSI)", () => {
    renderSidebar();
    fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    expect(useSidebarStore.getState().collapsed).toBe(true);
    fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    expect(useSidebarStore.getState().collapsed).toBe(false);
  });

  it("en teclados en español y latam (la tecla no da «\\») también colapsa", () => {
    renderSidebar();
    // Español (España): la tecla física de «\\» en ANSI da «ç».
    fireEvent.keyDown(window, { key: "ç", code: "Backslash", ctrlKey: true });
    expect(useSidebarStore.getState().collapsed).toBe(true);
    // Latinoamericano, ISO: la tecla junto al Shift izquierdo da «<».
    fireEvent.keyDown(window, { key: "<", code: "IntlBackslash", ctrlKey: true });
    expect(useSidebarStore.getState().collapsed).toBe(false);
  });

  it("sin el modificador, o con Shift, no hace nada (ni escribiendo)", async () => {
    renderSidebar();
    const input = document.createElement("textarea");
    document.body.append(input);
    input.focus();
    await userEvent.keyboard("k\\");
    fireEvent.keyDown(input, { key: "\\", code: "Backslash" });
    fireEvent.keyDown(input, { key: "K", ctrlKey: true, shiftKey: true });
    expect(push).not.toHaveBeenCalled();
    expect(useSidebarStore.getState().collapsed).toBe(false);
    expect(input).toHaveValue("k\\");
    input.remove();
  });
});

describe("SidebarNav · casos de uso", () => {
  const useCases = () => within(nav()).getByRole("list", { name: "Empezar una conversación" });

  it("muestra cinco casos de uso, uno por modo, entre los destinos y Recientes", () => {
    seedSessions([{ id: "a", minutesAgo: 1, text: "Primera" }]);
    renderSidebar();
    const names = within(useCases())
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).toEqual([
      "Organizar mi día",
      "Entender un tema",
      "Contar cómo vengo",
      "Charlar un rato",
      "Retomar una charla",
    ]);
    const memoria = screen.getByRole("link", { name: "Memoria" });
    const recent = screen.getByRole("link", { name: "Primera" });
    expect(
      memoria.compareDocumentPosition(useCases()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      useCases().compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("cada caso lleva un nodo con la marca de su modo", () => {
    renderSidebar();
    const button = within(useCases()).getByRole("button", { name: "Contar cómo vengo" });
    const node = button.querySelector<HTMLElement>("[aria-hidden] > span");
    expect(node?.style.backgroundColor).toBe("var(--mode-bienestar-mark)");
  });

  it("un clic abre una conversación nueva en ese modo sin tocar el modo activo", async () => {
    useActiveModeStore.getState().setMode("productividad");
    renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Entender un tema" }));
    const [session] = Object.values(useChatStore.getState().sessions);
    expect(session?.mode).toBe("estudio");
    expect(push).toHaveBeenCalledWith(`/chat/${session?.id}`);
    expect(useActiveModeStore.getState().mode).toBe("productividad");
  });

  it("dentro de una conversación siguen a mano", () => {
    seedSessions([{ id: "a", minutesAgo: 1, text: "Primera" }]);
    mockPathname = "/chat/a";
    renderSidebar();
    expect(within(useCases()).getAllByRole("button")).toHaveLength(5);
  });

  it("en el riel se ocultan como Recientes: fuera del foco y del árbol accesible", () => {
    useSidebarStore.setState({ collapsed: true });
    const { container } = renderSidebar();
    expect(
      screen.queryByRole("list", { name: "Empezar una conversación" }),
    ).not.toBeInTheDocument();
    const list = container.querySelector('ul[aria-label="Empezar una conversación"]');
    expect(list).toHaveAttribute("inert");
  });
});
