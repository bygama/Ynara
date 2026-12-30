import { render, screen } from "@testing-library/react";
import { ApiError } from "@ynara/core/api";
import type { SemanticMemoryOut } from "@ynara/shared-schemas";
import { expect, it, vi } from "vitest";

const failed = vi.hoisted(() => ({ isError: true, isPending: false, error: null as unknown }));
vi.mock("../api", () => ({
  SEARCH_MIN_LENGTH: 2,
  useMemorySearch: () => failed,
  useMemoryTimeline: () => failed,
  useMemoryDetail: () => failed,
  useMemoryRelated: () => failed,
}));
vi.mock("@/components/ui/LivingField", () => ({ LivingField: () => null }));
vi.mock("@/hooks/useActiveMode", () => ({ useActiveMode: () => "productividad" }));

import { BuscarView } from "./BuscarView";
import { MemoryDetailRoute } from "./MemoryDetailRoute";
import { MemoryDetailView } from "./MemoryDetailView";
import { MemoryView } from "./MemoryView";

const FACT: SemanticMemoryOut = {
  id: "00000000-0000-4000-8000-000000000001",
  user_id: "00000000-0000-4000-8000-000000000000",
  content: "Le gusta el café sin azúcar",
  importance: null,
  source_session_id: "00000000-0000-4000-8000-0000000000a1",
  created_at: "2026-12-10T12:00:00Z",
  updated_at: "2026-12-10T12:00:00Z",
};

// El diseño anterior no cambia hasta que se retire: estos textos son los suyos.
it("las pantallas del diseño anterior conservan sus textos", () => {
  const { rerender } = render(<BuscarView initialQuery="café" />);
  expect(screen.getByText("No pudimos buscar")).toBeInTheDocument();
  expect(screen.getByText("No pudimos completar la búsqueda.")).toBeInTheDocument();

  rerender(<MemoryView />);
  expect(screen.getByText("No pudimos traer tu memoria")).toBeInTheDocument();

  rerender(<MemoryDetailRoute memoryRef={FACT.id} rawLayer="semantic" />);
  expect(screen.getByText("No pudimos abrir este recuerdo")).toBeInTheDocument();
  failed.error = new ApiError(404, {});
  rerender(<MemoryDetailRoute memoryRef={FACT.id} rawLayer="semantic" key="gone" />);
  expect(screen.getByText("No encontramos este recuerdo")).toBeInTheDocument();

  rerender(
    <MemoryDetailView
      layer="semantic"
      item={FACT}
      related={[]}
      relatedPending={false}
      now={new Date(FACT.created_at)}
    />,
  );
  expect(screen.getByText("Nada más de esta conversación, por ahora.")).toBeInTheDocument();
});
