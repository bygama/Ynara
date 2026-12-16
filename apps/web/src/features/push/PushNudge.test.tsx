import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NUDGE_TTL_MS, PushNudge, readNudge, shouldNudge } from "./PushNudge";
import type { PushState } from "./state";

const base = {
  state: "off" as PushState,
  permission: "default" as const,
  upcoming: true,
  closed: false,
};

describe("shouldNudge", () => {
  it("ofrece los avisos solo si nunca se pidió el permiso y hay algo por delante", () => {
    expect(shouldNudge(base)).toBe(true);
    expect(shouldNudge({ ...base, upcoming: false })).toBe(false);
    expect(shouldNudge({ ...base, closed: true })).toBe(false);
    expect(shouldNudge({ ...base, permission: "granted" })).toBe(false);
    expect(shouldNudge({ ...base, permission: "denied" })).toBe(false);
  });

  it("no empuja si el navegador o el servidor no pueden", () => {
    for (const state of [
      "unsupported",
      "ios-install",
      "unavailable",
      "loading",
      "error",
      "on",
    ] as const) {
      expect(shouldNudge({ ...base, state })).toBe(false);
    }
  });
});

describe("readNudge", () => {
  const now = 1_800_000_000_000;

  it("sin nada guardado, todavía no empezó", () => {
    expect(readNudge(null, now)).toEqual({ closed: false, since: null });
    expect(readNudge("basura", now)).toEqual({ closed: false, since: null });
  });

  it("contestado o descartado, terminó para siempre", () => {
    expect(readNudge("closed", now).closed).toBe(true);
    expect(readNudge("1", now).closed).toBe(true);
  });

  it("se cae solo a los tres días", () => {
    expect(readNudge(`since:${now - NUDGE_TTL_MS + 1}`, now).closed).toBe(false);
    expect(readNudge(`since:${now - NUDGE_TTL_MS}`, now)).toEqual({
      closed: true,
      since: now - NUDGE_TTL_MS,
    });
  });
});

describe("PushNudge", () => {
  it("«Prender avisos» prende ahí mismo y «Ahora no» lo saca", async () => {
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(<PushNudge busy={false} onAccept={onAccept} onDismiss={onDismiss} />);
    expect(screen.getByText("¿Te aviso a la hora?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Prender avisos" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Ahora no" }));
    expect(onDismiss).toHaveBeenCalled();
  });

  it("mientras pide el permiso, no responde pero conserva el foco", async () => {
    const onAccept = vi.fn();
    render(<PushNudge busy onAccept={onAccept} onDismiss={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Prender avisos" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(onAccept).not.toHaveBeenCalled();
  });
});
