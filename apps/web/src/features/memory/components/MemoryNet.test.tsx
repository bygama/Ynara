import { act, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildMemoryList } from "../mocks";
import {
  degrees,
  dotRect,
  islandRect,
  islands,
  type LayoutBox,
  type MemLink,
  type MemNode,
  memoryLinks,
  nodeScale,
  overlaps,
  toNodes,
} from "../net";
import { MemoryNet, resetWeave } from "./MemoryNet";

const BOX: LayoutBox = { width: 340, height: 340, rest: 64, push: 2400 };
const NOW = new Date(Date.UTC(2026, 11, 11, 12));
const DATE = new Date(Date.UTC(2026, 11, 10, 12)).toISOString();

function node(key: string, text: string): MemNode {
  return {
    key,
    layer: "semantic",
    id: key,
    ref: key,
    text,
    date: DATE,
    sessionId: null,
    sensitive: false,
    retentionDays: null,
    editable: null,
  };
}

// Una estrella (a con b y c) y un punto suelto (d).
const NODES = [
  node("a", "Arrancás la tesis por el capítulo 3."),
  node("b", "La directora de tesis es Laura."),
  node("c", "Te reunís con Laura los martes."),
  node("d", "Querés viajar a Bariloche en febrero."),
];
const LINKS: MemLink[] = [
  { a: "a", b: "b", why: "Tesis" },
  { a: "a", b: "c", why: "Tesis" },
];
const ALL = new Set(NODES.map((n) => n.key));

function setup(props: Partial<Parameters<typeof MemoryNet>[0]> = {}) {
  const onSelect = vi.fn();
  const onOpen = vi.fn();
  const view = render(
    <MemoryNet
      nodes={NODES}
      links={LINKS}
      visible={ALL}
      selected="d"
      box={BOX}
      now={NOW}
      onSelect={onSelect}
      onOpen={onOpen}
      {...props}
    />,
  );
  const el = (key: string) => view.container.querySelector(`[data-mem="${key}"]`) as SVGGElement;
  const tag = (key: string) => {
    const i = NODES.findIndex((n) => n.key === key);
    return view.container.querySelectorAll(".y-mem-tag")[i] as SVGGElement;
  };
  const layer = () => (view.container.querySelector(".y-mem-layer") as SVGGElement).style.transform;
  const svg = view.container.querySelector("svg.y-mem-net") as SVGSVGElement;
  return { ...view, el, tag, layer, svg, onSelect, onOpen };
}

beforeEach(() => {
  resetWeave();
});

describe("MemoryNet — el vecindario, la búsqueda, el zoom y el arrastre", () => {
  it("pasar el cursor por un punto enciende su vecindario y baja el resto", () => {
    const { el, tag, container } = setup();
    fireEvent.pointerEnter(el("a"), { pointerType: "mouse" });
    expect(el("a")).toHaveClass("is-hot");
    expect(el("b")).not.toHaveClass("is-dim");
    expect(el("c")).not.toHaveClass("is-dim");
    expect(el("d")).toHaveClass("is-dim");
    // Sus vínculos se encienden; el rótulo del punto pleno, el de los vecinos tenue.
    expect(container.querySelectorAll("line.is-on")).toHaveLength(2);
    expect(tag("a")).toHaveClass("is-full");
    expect(tag("b")).toHaveClass("is-soft");
    expect(tag("d")).not.toHaveClass("is-full");
    fireEvent.pointerLeave(el("a"), { pointerType: "mouse" });
    expect(el("d")).not.toHaveClass("is-dim");
    expect(container.querySelectorAll(".y-mem-node.is-hot")).toHaveLength(0);
  });

  it("con el dedo no hay «pasar por encima»", () => {
    const { el } = setup();
    fireEvent.pointerEnter(el("a"), { pointerType: "touch" });
    expect(el("a")).not.toHaveClass("is-hot");
  });

  it("cada punto se nombra con su recuerdo entero", () => {
    const { el } = setup();
    expect(el("b")).toHaveAccessibleName("La directora de tesis es Laura.");
    expect(el("b").querySelector("title")?.textContent).toBe("La directora de tesis es Laura.");
  });

  it("un punto sensible dice que lo es y no muestra su texto", () => {
    const secret = {
      ...node("s", "Hablaron de la ansiedad de esta semana."),
      layer: "episodic" as const,
      sensitive: true,
    };
    const { el, container } = setup({ nodes: [...NODES, secret], visible: new Set([...ALL, "s"]) });
    fireEvent.pointerEnter(el("s"), { pointerType: "mouse" });
    expect(el("s")).toHaveAccessibleName(/^Momento · .+ · Sensible$/);
    expect(container.querySelectorAll(".y-mem-tag")[NODES.length]).toHaveTextContent("Sensible");
    expect(container.innerHTML).not.toContain("ansiedad");
  });

  it("con el teclado el vecindario también se ve, y Escape lo suelta", async () => {
    // jsdom no implementa la heurística de `:focus-visible`: el foco con Tab cuenta como visible.
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, "matches").mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      if (selector === ":focus-visible") return this === document.activeElement;
      return matches.call(this, selector);
    });
    const user = userEvent.setup();
    const { el, onSelect } = setup({ selected: "a" });
    await user.tab();
    expect(el("a")).toHaveFocus();
    expect(el("a")).toHaveClass("is-hot");
    expect(el("d")).toHaveClass("is-dim");
    await user.keyboard("{ArrowRight}");
    expect(el("b")).toHaveFocus();
    expect(onSelect).toHaveBeenLastCalledWith("b");
    await user.keyboard("{Escape}");
    expect(el("b")).not.toHaveClass("is-hot");
    expect(el("d")).not.toHaveClass("is-dim");
    spy.mockRestore();
  });

  it("buscar baja lo que no coincide, sin mover nada", () => {
    const { el, tag, rerender } = setup();
    const before = NODES.map((n) => el(n.key).style.transform);
    rerender(
      <MemoryNet
        nodes={NODES}
        links={LINKS}
        visible={ALL}
        selected="d"
        box={BOX}
        now={NOW}
        matches={new Set(["b", "c"])}
        onSelect={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(el("a")).toHaveClass("is-dim");
    expect(el("d")).toHaveClass("is-dim");
    expect(el("b")).not.toHaveClass("is-dim");
    expect(tag("b")).toHaveClass("is-full");
    expect(tag("a")).toHaveClass("is-mute");
    expect(NODES.map((n) => el(n.key).style.transform)).toEqual(before);
  });

  it("con la red enfocada, + y - acercan y alejan y 0 encuadra (sin animar)", async () => {
    const user = userEvent.setup();
    const { layer } = setup();
    await user.tab();
    await user.keyboard("+");
    expect(layer()).toContain("scale(1.4000)");
    await user.keyboard("+");
    expect(layer()).toContain("scale(1.9600)");
    await user.keyboard("-");
    expect(layer()).toContain("scale(1.4000)");
    await user.keyboard("0");
    expect(layer()).toBe("translate(0.00px, 0.00px) scale(1.0000)");
  });

  it("los controles acercan, alejan y encuadran; en reposo no hay qué encuadrar", () => {
    const { getByRole, layer } = setup();
    const home = getByRole("button", { name: "Encuadrar la red" });
    expect(home).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(getByRole("button", { name: "Acercar" }));
    expect(layer()).toContain("scale(1.4000)");
    expect(home).not.toHaveAttribute("aria-disabled");
    fireEvent.click(home);
    expect(layer()).toBe("translate(0.00px, 0.00px) scale(1.0000)");
    expect(home).toHaveAttribute("aria-disabled", "true");
  });

  it("la rueda sola no hace zoom (la página scrollea); con Ctrl, sí", async () => {
    const { svg, layer } = setup();
    const plain = fireEvent.wheel(svg, { deltaY: -100 });
    expect(plain).toBe(true);
    const zoom = fireEvent.wheel(svg, { deltaY: -100, ctrlKey: true });
    // Con Ctrl la rueda es del lienzo: el navegador no hace zoom de la página.
    expect(zoom).toBe(false);
    // El DOM se escribe en el cuadro siguiente.
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    const k = Number(/scale\(([\d.]+)\)/.exec(layer())?.[1]);
    expect(k).toBeGreaterThan(1);
  });

  it("un toque sin moverse abre la hoja", () => {
    const { el, svg, onOpen } = setup();
    const dot = el("b").querySelector(".y-mem-dot") as Element;
    fireEvent.pointerDown(dot, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 102, clientY: 101 });
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 102, clientY: 101 });
    // `detail` 1: un click de puntero (con el teclado llega 0 y no hay viaje a la hoja).
    fireEvent.click(dot, { detail: 1 });
    expect(onOpen).toHaveBeenCalledWith("b", expect.objectContaining({ size: expect.any(Number) }));
    expect(el("b").style.transform).not.toBe("");
  });

  it("arrastrar un punto lo mueve con sus vínculos y no abre la hoja", () => {
    const { el, svg, container, onOpen, onSelect } = setup();
    const from = el("b").style.transform;
    const line = container.querySelector("line") as SVGLineElement;
    const dot = el("b").querySelector(".y-mem-dot") as Element;
    fireEvent.pointerDown(dot, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 130, clientY: 140 });
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 130, clientY: 140 });
    fireEvent.click(dot);
    expect(onOpen).not.toHaveBeenCalled();
    // Agarrar un punto no cambia el elegido.
    expect(onSelect).not.toHaveBeenCalled();
    const parse = (t: string) => t.match(/-?[\d.]+/g)?.map(Number) ?? [];
    const [x0, y0] = parse(from);
    const [x1, y1] = parse(el("b").style.transform);
    expect((x1 ?? 0) - (x0 ?? 0)).toBeCloseTo(30, 0);
    expect((y1 ?? 0) - (y0 ?? 0)).toBeCloseTo(40, 0);
    // El vínculo a–b termina donde quedó el punto.
    expect(Number(line.getAttribute("x2"))).toBeCloseTo(x1 ?? 0, 0);
    // «Encuadrar» lo devuelve a su lugar.
    fireEvent.click(container.querySelector('[aria-label="Encuadrar la red"]') as Element);
    expect(el("b").style.transform).toBe(from);
  });
});

describe("MemoryNet — los nombres de los temas", () => {
  const nodes = toNodes(buildMemoryList(new Date("2026-12-29T15:00:00Z")));
  const links = memoryLinks(nodes);
  const degree = degrees(links);
  const everyone = new Set(nodes.map((n) => n.key));
  const net = (selected: string) => (
    <MemoryNet
      nodes={nodes}
      links={links}
      visible={everyone}
      selected={selected}
      box={BOX}
      now={NOW}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
    />
  );
  /** Un lienzo de ese tamaño, con la barra abajo a la izquierda. */
  function canvas(width: number, height: number) {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains("y-mem-tools")
        ? new DOMRect(8, height - 52, Math.min(width - 16, 352), 44)
        : new DOMRect(0, 0, width, height);
    });
  }
  const at = (el: Element) => {
    const [, x, y] =
      /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec((el as SVGElement).style.transform) ?? [];
    return { x: Number(x), y: Number(y) };
  };
  const names = (root: ParentNode) =>
    [...root.querySelectorAll(".y-mem-island:not(.is-mute)")].map((el) => ({
      name: el.textContent ?? "",
      rect: (width: number) => islandRect(at(el).x, at(el).y, width, 1),
    }));

  beforeEach(() => {
    globalThis.DOMRect ??= class {
      constructor(
        public x = 0,
        public y = 0,
        public width = 0,
        public height = 0,
      ) {}
      get left() {
        return this.x;
      }
      get top() {
        return this.y;
      }
      get right() {
        return this.x + this.width;
      }
      get bottom() {
        return this.y + this.height;
      }
    } as unknown as typeof DOMRect;
  });

  it.each([
    ["el celular", 343, 411],
    ["la compu", 860, 580],
  ])(
    "en %s no pisan ningún punto, sea cual sea el elegido",
    (_where, width, height) => {
      canvas(width, height);
      const { container, rerender } = render(net(nodes[0]?.key ?? ""));
      const crossed: string[] = [];
      for (const chosen of nodes.filter((_, i) => i % 4 === 0)) {
        rerender(net(chosen.key));
        for (const { name, rect } of names(container)) {
          for (const el of container.querySelectorAll("[data-mem]")) {
            const key = el.getAttribute("data-mem") ?? "";
            const scale = nodeScale(degree.get(key) ?? 0);
            // Lo que se dibuja: el elegido es un diamante; un vecino crece 1,3.
            const r = 5 * scale * (key === chosen.key ? 1.6 * Math.SQRT2 : 1.3);
            const { x, y } = at(el);
            if (overlaps(dotRect(x, y, r), rect(name.length * 7))) crossed.push(`${name} y ${key}`);
          }
        }
      }
      expect(crossed).toEqual([]);
    },
    20_000,
  );

  it("en el celular, con el más nuevo elegido, todos los temas llevan su nombre", () => {
    canvas(343, 411);
    const { container } = render(net(nodes[0]?.key ?? ""));
    expect(
      names(container)
        .map((n) => n.name)
        .sort(),
    ).toEqual(
      islands(nodes, links)
        .map((i) => i.name)
        .sort(),
    );
  });

  it("cuando llega la letra de la casa, los nombres se miden y se ubican de nuevo", async () => {
    canvas(343, 411);
    let width = 40;
    let arrive = () => {};
    const ready = new Promise<void>((ok) => {
      arrive = ok;
    });
    Object.defineProperty(document, "fonts", { value: { ready }, configurable: true });
    Object.defineProperty(SVGElement.prototype, "getComputedTextLength", {
      value: () => width,
      configurable: true,
    });
    try {
      const { container } = render(net(nodes[0]?.key ?? ""));
      const lead = () =>
        container.querySelector(".y-mem-island-dia")?.getAttribute("x") ?? "sin nombre";
      const before = lead();
      width = 90;
      await act(async () => arrive());
      expect(Number(lead())).toBe(Number(before) - 25);
    } finally {
      Reflect.deleteProperty(document, "fonts");
      Reflect.deleteProperty(SVGElement.prototype, "getComputedTextLength");
    }
  });
});
