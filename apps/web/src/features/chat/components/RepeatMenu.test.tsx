import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RepeatMenu } from "./RepeatMenu";

const { reducedMock } = vi.hoisted(() => ({ reducedMock: vi.fn(() => false) }));
vi.mock("@/hooks/useReducedMotion", () => ({ useReducedMotion: () => reducedMock() }));

afterEach(() => {
  reducedMock.mockReturnValue(false);
});

describe("RepeatMenu", () => {
  it("nace del chevron con escala y fundido; con movimiento reducido, solo el fundido", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<RepeatMenu onPick={vi.fn()} disabled={false} />);
    await user.click(screen.getByRole("button", { name: "Repetir de otra forma" }));
    expect(screen.getByRole("menu").className).toContain("starting:scale-[0.96]");
    unmount();

    reducedMock.mockReturnValue(true);
    render(<RepeatMenu onPick={vi.fn()} disabled={false} />);
    await user.click(screen.getByRole("button", { name: "Repetir de otra forma" }));
    const menu = screen.getByRole("menu");
    expect(menu.className).toContain("starting:opacity-0");
    expect(menu.className).not.toContain("scale-[0.96]");
  });
});
