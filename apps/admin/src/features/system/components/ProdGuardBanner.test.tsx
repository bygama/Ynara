import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProdGuardBanner } from "./ProdGuardBanner";

describe("ProdGuardBanner", () => {
  it("en producción (guard apagado por el backend) lo dice como estado esperado, no como alerta", () => {
    render(<ProdGuardBanner guardActive={false} isProdInDev={false} dbTarget="postgres" />);
    expect(screen.getByText("Producción")).toBeInTheDocument();
    expect(screen.getByRole("heading")).toHaveTextContent(/Estás en producción/);
    expect(screen.queryByText(/no se garantiza/)).not.toBeInTheDocument();
  });

  it("en desarrollo con el guard activo lo muestra protegido", () => {
    render(<ProdGuardBanner guardActive isProdInDev={false} dbTarget="localhost" />);
    expect(screen.getByText("Guard activo")).toBeInTheDocument();
  });

  it("en desarrollo apuntando a producción avisa el peligro", () => {
    render(<ProdGuardBanner guardActive isProdInDev dbTarget="x.pooler.supabase.com" />);
    expect(screen.getByRole("heading")).toHaveTextContent(/base de datos de producción/);
  });
});
