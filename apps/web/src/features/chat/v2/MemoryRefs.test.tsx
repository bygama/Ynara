import { fireEvent, render, screen } from "@testing-library/react";
import type { MemoryRef } from "@ynara/shared-schemas";
import type { AnchorHTMLAttributes } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

type Lookup = { isPending: boolean; isError: boolean; data?: unknown };
const lookups = new Map<string, Lookup>();
const asked: string[] = [];
vi.mock("@ynara/core/features/memory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ynara/core/features/memory")>();
  return {
    ...actual,
    useMemoryRef: (ref: MemoryRef) => {
      asked.push(ref.ref);
      return lookups.get(ref.ref) ?? { isPending: true, isError: false };
    },
  };
});

const { MemoryRefs, memoryRefsLabel, refHref } = await import("./MemoryRefs");

const FACT: MemoryRef = { layer: "semantic", ref: "11111111-1111-4111-8111-111111111111" };
const MOMENT: MemoryRef = { layer: "episodic", ref: "22222222-2222-4222-8222-222222222222" };

beforeEach(() => {
  lookups.clear();
  asked.length = 0;
});

describe("MemoryRefs («Tenía a mano N recuerdos»)", () => {
  it("dice cuántos, en singular y en plural", () => {
    expect(memoryRefsLabel(1)).toBe("Tenía a mano un recuerdo");
    expect(memoryRefsLabel(3)).toBe("Tenía a mano 3 recuerdos");
  });

  it("sin recuerdos no dibuja nada", () => {
    const { container } = render(<MemoryRefs refs={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("plegada no pide ningún recuerdo; al abrir pide cada uno y lo muestra", () => {
    lookups.set(FACT.ref, {
      isPending: false,
      isError: false,
      data: {
        status: "found",
        item: {
          id: FACT.ref,
          content: "Prefiere estudiar a la mañana",
          importance: 50,
          source_session_id: null,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        },
      },
    });
    lookups.set(MOMENT.ref, { isPending: false, isError: false, data: { status: "gone" } });
    render(<MemoryRefs refs={[FACT, MOMENT]} />);
    const toggle = screen.getByRole("button", { name: "Tenía a mano 2 recuerdos" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(asked).toEqual([]);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(asked).toEqual(expect.arrayContaining([FACT.ref, MOMENT.ref]));
    const link = screen.getByRole("link", { name: /Prefiere estudiar a la mañana/ });
    expect(link).toHaveAttribute("href", `/memoria?recuerdo=${FACT.ref}&capa=semantic`);
    // Un 404 no es un error: ya no está.
    expect(screen.getByText(/Ya no está/)).toBeInTheDocument();
  });

  it("mientras llega, lo dice", () => {
    render(<MemoryRefs refs={[FACT]} />);
    fireEvent.click(screen.getByRole("button", { name: "Tenía a mano un recuerdo" }));
    expect(screen.getByText("Buscando el recuerdo…")).toBeInTheDocument();
  });
});

describe("refHref", () => {
  it("una costumbre no pone su key (texto del recuerdo) en la URL", () => {
    expect(refHref({ layer: "procedural", ref: "estudia de noche" })).toBe("/memoria");
    expect(refHref(FACT)).toBe(`/memoria?recuerdo=${FACT.ref}&capa=semantic`);
  });
});
