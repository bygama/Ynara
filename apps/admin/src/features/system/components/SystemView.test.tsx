import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { systemFixture } from "@/fixtures/system";
import type { AdminSystemOutT, AiLastCallT } from "../schemas";
import { SystemStatus } from "./SystemView";

function withMain(last_call: AiLastCallT | null | undefined): AdminSystemOutT {
  const base = systemFixture(new Date());
  const [main] = base.ai.llm.providers;
  if (!main) throw new Error("el fixture trae un proveedor");
  return {
    ...base,
    ai: { ...base.ai, llm: { backend: "api", providers: [{ ...main, last_call }] } },
  };
}

describe("SystemStatus", () => {
  it("no da por buena una IA de la que no se sabe el saldo", () => {
    render(<SystemStatus data={withMain(null)} />);
    expect(screen.getByText(/No sabemos si queda saldo/)).toBeInTheDocument();
    expect(screen.getByText("No hay")).toBeInTheDocument();
  });

  it("dice que se quedó sin saldo", () => {
    render(
      <SystemStatus
        data={withMain({
          last_ok_at: null,
          last_error_at: new Date().toISOString(),
          last_error_kind: "no_credit",
        })}
      />,
    );
    expect(screen.getByText("Sin saldo")).toBeInTheDocument();
  });

  it("en producción la base real no es una alerta; en desarrollo, sí", () => {
    const base = withMain(null);
    const guard = { active: false, db_target: "postgres", is_prod_in_dev: false };
    const { rerender } = render(<SystemStatus data={{ ...base, guard }} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Producción")).toBeInTheDocument();
    rerender(
      <SystemStatus data={{ ...base, guard: { ...guard, active: true, is_prod_in_dev: true } }} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("usa la base real");
  });

  it("nombra los modelos propios de un modo y de las tareas internas", () => {
    const base = withMain(null);
    const [main] = base.ai.llm.providers;
    if (!main) throw new Error("el fixture trae un proveedor");
    const aliases = ["agente", "estudio", "clasificador", "consolidacion", "otra"];
    const models = aliases.map((alias) => ({ alias, model_id: `m-${alias}` }));
    const llm = { ...base.ai.llm, providers: [{ ...main, models }] };
    render(<SystemStatus data={{ ...base, ai: { ...base.ai, llm } }} />);
    for (const label of ["Usar herramientas", "Responder en Estudio", "Elegir el modo"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText("Guardar recuerdos")).toBeInTheDocument();
    expect(screen.getByText("otra")).toBeInTheDocument();
  });

  it("nunca pinta una URL completa", () => {
    const { container } = render(<SystemStatus data={systemFixture()} />);
    expect(container.textContent).not.toContain("://");
  });
});
