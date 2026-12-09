import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatHoyDate } from "../format";

vi.mock("@/components/ui/YnaraOrb", () => ({ YnaraOrb: () => null }));
vi.mock("@/components/ui/ModeSheet", () => ({ ModeSheet: () => null }));
vi.mock("@/features/chat/autoMode", () => ({ useNewChatMode: () => "productividad" }));

const { HoyHeader } = await import("./HoyHeader");

describe("HoyHeader", () => {
  it("la fecha va en tinta plena: cae sobre el fondo vivo, donde la secundaria no llega a AA", () => {
    const now = new Date(2026, 11, 8, 10);
    render(<HoyHeader displayName="Mateo" activeMode="productividad" now={now} />);

    const date = screen.getByText(formatHoyDate(now));
    expect(date).toHaveClass("text-[var(--color-ink)]");
    expect(date).not.toHaveClass("text-[var(--color-ink-soft)]");
  });
});
