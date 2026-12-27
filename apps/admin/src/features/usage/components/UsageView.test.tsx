import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ConsumoPage from "@/app/(panel)/consumo/page";
import { NAV_ITEMS } from "@/components/shell/nav-items";
import { usageFixture } from "@/fixtures/usage";
import type { AdminUsageOutT } from "../schemas";

/** La pantalla con el hook reemplazado: acá se prueba lo que se lee, no la red. */

const refetch = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => ({ current: {} as Record<string, unknown>, days: [] as number[] }));

vi.mock("../hooks/useUsage", () => ({
  USAGE_DAYS: [7, 30, 90],
  useUsage: (days: number) => {
    query.days.push(days);
    return {
      isPending: false,
      isError: false,
      isPlaceholderData: false,
      refetch,
      ...query.current,
    };
  },
}));

const { UsageView } = await import("./UsageView");

const EMPTY: AdminUsageOutT = {
  days: 30,
  since: "2026-11-11",
  today: "2026-12-10",
  monthly_budget_usd: 100,
  month: {
    start: "2026-12-01",
    cost_micros: 0,
    estimated_calls: 0,
    estimated_cost_micros: 0,
    uncosted_calls: 0,
  },
  rows: [],
};

const withMonth = (cost_micros: number): AdminUsageOutT => ({
  ...EMPTY,
  month: { ...EMPTY.month, cost_micros },
});

beforeEach(() => {
  query.current = {};
  query.days = [];
});

describe("UsageView", () => {
  it("anuncia la carga", () => {
    query.current = { isPending: true };
    render(<UsageView />);
    expect(screen.getByRole("status")).toHaveTextContent("Cargando el consumo…");
  });

  it("con error ofrece reintentar", async () => {
    query.current = { isError: true };
    render(<UsageView />);
    expect(screen.getByText("No pudimos cargar el consumo.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledOnce();
    // Se puede volver a otro período sin recargar.
    await userEvent.click(screen.getByRole("radio", { name: "7 días" }));
    expect(query.days.at(-1)).toBe(7);
  });

  it("sin uso muestra el mes igual y lo dice", () => {
    query.current = { data: EMPTY };
    render(<UsageView />);
    expect(screen.getByText("Nadie usó la IA en los últimos 30 días.")).toBeInTheDocument();
    expect(screen.getByText("0,0% de US$100,00")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("avisa en texto desde 80% y al superar el presupuesto", () => {
    query.current = { data: withMonth(85_000_000) };
    const { unmount } = render(<UsageView />);
    expect(screen.getByRole("status")).toHaveTextContent("ya llegó al 80% del presupuesto");
    unmount();

    query.current = { data: withMonth(112_500_000) };
    render(<UsageView />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "superó el presupuesto del mes por US$12,50",
    );
    expect(screen.getByText("112,5% de US$100,00")).toBeInTheDocument();
  });

  it("con datos muestra las secciones y solo el id corto de cada persona", () => {
    const data = usageFixture(30);
    query.current = { data };
    render(<UsageView />);

    for (const name of [
      "Gasto contra el presupuesto",
      "Gasto por día",
      "Promedio por persona activa",
      "Gasto por persona",
      "Gasto por modelo",
    ]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    const ids = [...new Set(data.rows.map((r) => r.user_id))];
    const people = within(screen.getByRole("table")).getAllByRole("rowheader");
    expect(people.map((el) => el.textContent).sort()).toEqual(
      ids.map((id) => id.slice(0, 8)).sort(),
    );
    expect(screen.getByText("Sin precio cargado: su gasto no se conoce.")).toBeInTheDocument();
    expect(screen.getByText("En este período falta una parte del gasto:")).toBeInTheDocument();
  });

  it("sin nadie Premium lo dice en vez de mostrar un promedio", () => {
    const data = usageFixture(30);
    query.current = { data: { ...data, rows: data.rows.filter((r) => r.plan === "free") } };
    render(<UsageView />);
    expect(screen.getByText("Sin personas activas")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("el selector cambia los días que se piden", async () => {
    query.current = { data: EMPTY };
    render(<UsageView />);
    expect(query.days.at(-1)).toBe(30);
    await userEvent.click(screen.getByRole("radio", { name: "90 días" }));
    expect(query.days.at(-1)).toBe(90);
  });
});

describe("página Consumo", () => {
  it("dice que es estimado y que no incluye la voz", () => {
    query.current = { data: EMPTY };
    render(<ConsumoPage />);
    expect(screen.getByText(/Es un gasto estimado/)).toHaveTextContent(
      "No incluye la voz (ElevenLabs): hoy ese costo no se guarda",
    );
  });

  it("está en el menú", () => {
    const items = NAV_ITEMS.flatMap((group) => group.items);
    expect(items).toContainEqual(expect.objectContaining({ href: "/consumo", label: "Consumo" }));
  });
});
