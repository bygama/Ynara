import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Plan } from "@ynara/shared-schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UseVoice, VoiceLevel, VoiceState } from "@/features/chat/useVoice";

/**
 * El tope de voz de hoy con el plan pago prendido: el mensaje de siempre y, con el plan
 * gratuito, «Pasar a Premium», que cierra la voz.
 */

const flags = vi.hoisted(() => ({ paidPlan: true, newDesign: true }));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));
const plan = vi.hoisted(() => ({ value: "free" as Plan }));
vi.mock("@ynara/core/features/billing", () => ({
  useBillingMe: () => ({ data: { plan: plan.value } }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/hoy",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@ynara/core/features/profile", () => ({
  useMe: () => ({ data: { preferences: { hands_free: false } } }),
}));
vi.mock("@/components/kit/ToastStack", () => ({ useToast: () => vi.fn() }));
vi.mock("@/features/chat/useChatStream", () => ({
  useChatStream: () => ({ send: vi.fn(), cancel: vi.fn(), isStreaming: false }),
}));

const QUOTA: VoiceState = {
  kind: "error",
  code: "voice_quota_exceeded",
  message: "Llegaste al límite de voz de hoy.",
};
let voiceState: VoiceState = QUOTA;
vi.mock("@/features/chat/useVoice", () => ({
  isVoiceSupported: () => true,
  useVoice: (): UseVoice & { level: VoiceLevel } => ({
    level: () => null,
    state: voiceState,
    supported: true,
    press: vi.fn(),
    cancel: vi.fn(),
    dismiss: vi.fn(),
    speakReply: vi.fn(),
    unlock: vi.fn(),
  }),
}));

const { useChatStore } = await import("@/features/chat/store");
const { VoiceScreen, VOICE_QUOTA_COPY } = await import("./VoiceScreen");

function renderScreen() {
  const onClose = vi.fn();
  render(<VoiceScreen active onClose={onClose} onReady={() => {}} onListeningChange={() => {}} />);
  return { onClose };
}

beforeEach(() => {
  flags.paidPlan = true;
  plan.value = "free";
  voiceState = QUOTA;
  useChatStore.getState().reset();
});

describe("el tope de voz con el plan pago", () => {
  it("con el gratuito, el mensaje de siempre y «Pasar a Premium», que cierra la voz", async () => {
    const { onClose } = renderScreen();
    expect(screen.getByText(VOICE_QUOTA_COPY.state)).toBeInTheDocument();
    expect(screen.getByText(VOICE_QUOTA_COPY.hint)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Pasar a Premium" });
    expect(link).toHaveAttribute("href", "/tu?plan=premium&desde=tope");
    await userEvent.setup().click(link);
    expect(onClose).toHaveBeenCalled();
  });

  it("con Premium, no hay enlace", () => {
    plan.value = "premium";
    renderScreen();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("otro error de la voz no ofrece Premium", () => {
    voiceState = {
      kind: "error",
      code: "voice_unavailable",
      message: "La voz no está disponible.",
    };
    renderScreen();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
