import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { ChatHead } from "./ChatHead";

const me = vi.hoisted(() => ({
  data: undefined as { preferences: Record<string, unknown> } | undefined,
}));
const prefs = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock("@/features/profile/api", () => ({
  useMe: () => me,
  useUpdatePreferences: () => prefs,
}));
vi.mock("./HistorySheet", () => ({ HistorySheet: () => null }));

function renderHead() {
  return render(
    <ToastProvider>
      <ChatHead title="Una charla" sessionId="s1" />
    </ToastProvider>,
  );
}

describe("ChatHead — leer las respuestas", () => {
  beforeEach(() => {
    me.data = { preferences: { speak_replies: false } };
    prefs.mutateAsync.mockReset();
    prefs.mutateAsync.mockImplementation(async (patch: Record<string, unknown>) => {
      Object.assign(me.data?.preferences ?? {}, patch);
      return {};
    });
  });

  it("es un interruptor con el ajuste de la cuenta y lo cambia desde el chat", async () => {
    renderHead();
    const toggle = screen.getByRole("button", { name: "Leer las respuestas en voz alta" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(prefs.mutateAsync).toHaveBeenCalledWith({ speak_replies: true }));
  });

  it("prendido en la cuenta, arranca prendido", () => {
    me.data = { preferences: { speak_replies: true } };
    renderHead();
    expect(screen.getByRole("button", { name: "Leer las respuestas en voz alta" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("hasta que llega la cuenta, queda quieto", () => {
    me.data = undefined;
    renderHead();
    expect(screen.getByRole("button", { name: "Leer las respuestas en voz alta" })).toBeDisabled();
  });
});
