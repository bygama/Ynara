import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import GastoPage from "@/app/(panel)/gasto/page";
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
    query.current = { data: undefined };
    render(<UsageView />);
    expect(screen.getByRole("status")).toHaveTextContent("Cargando el gasto");
  });

  it("con error ofrece reintentar", async () => {
    query.current = { isError: true };
    render(<UsageView />);
    expect(screen.getByText("No pudimos cargar el gasto.")).toBeInTheDocument();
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
    expect(screen.getByRole("heading", { name: "Gasto de diciembre" })).toBeInTheDocument();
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
  });

  it("con datos muestra las secciones y ningún id de persona", () => {
    const data = usageFixture(30);
    query.current = { data };
    const { container } = render(<UsageView />);

    for (const name of ["Gasto por día", "Lo que cuesta cada persona", "Qué modelos se usaron"]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    for (const { user_id } of data.rows) {
      expect(container.textContent).not.toContain(user_id.slice(0, 8));
    }
    expect(screen.getByRole("link", { name: "Ver el gasto de cada una" })).toHaveAttribute(
      "href",
      "/personas",
    );
    expect(screen.getByText(/Sin precio cargado: su gasto no se conoce/)).toBeInTheDocument();
    expect(screen.getAllByText(/Faltan los costos de \d+ llamadas/)).toHaveLength(2);
  });

  it("sin nadie Premium lo dice en vez de mostrar un promedio", () => {
    const data = usageFixture(30);
    query.current = { data: { ...data, rows: data.rows.filter((r) => r.plan === "free") } };
    render(<UsageView />);
    expect(screen.getByText("Nadie la usó con este plan.")).toBeInTheDocument();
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

describe("página Gasto", () => {
  it("dice que la voz no está en el número", () => {
    query.current = { data: EMPTY };
    render(<GastoPage />);
    expect(screen.getByText("No incluye la voz")).toBeInTheDocument();
  });
});
