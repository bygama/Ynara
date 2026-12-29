import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// La lógica de validación + `PATCH /v1/users/me` (incluido el huso horario) vive
// ahora en `submitOnboarding` (@ynara/core), testeada en core
// (`completion.test.ts`). Acá testeamos lo que aporta el HOOK: el `onSuccess`
// (commit al user store, seed del modo activo, celebración) y el mapeo de
// errores. Por eso mockeamos `submitOnboarding`, NO el cliente HTTP.
const submitOnboarding = vi.fn();
vi.mock("@ynara/core/features/onboarding", async () => {
  const actual = await vi.importActual<typeof import("@ynara/core/features/onboarding")>(
    "@ynara/core/features/onboarding",
  );
  return { ...actual, submitOnboarding: (...args: unknown[]) => submitOnboarding(...args) };
});

const flags = vi.hoisted(() => ({
  newDesign: false,
  avisos: false,
  checkin: false,
  paidPlan: false,
}));
vi.mock("@/lib/features", () => ({ FEATURES: flags }));

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { ApiError } = await import("@/lib/api");
const { useUserStore } = await import("@/stores/user");
const { useActiveModeStore } = await import("@/stores/mode");
const { useOnboardingStore } = await import("../store");
const { useCelebrationStore } = await import("../celebration");
const { useAboutLaterStore } = await import("../aboutLater");
const { useCompleteOnboarding } = await import("./useCompleteOnboarding");

function wrapper({ children }: { children: React.ReactNode }) {
  // retry: false — convención del repo para tests de hooks de data.
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

// El `onSuccess` del hook lee `authedUserId`/`authedToken` del draft para el
// commit al user store; sembramos auth para que no corte ahí.
function seedDraftAuth() {
  const ob = useOnboardingStore.getState();
  ob.reset();
  ob.setDisplayName("Mateo");
  ob.setAuth({ userId: "u1", token: "t1", mode: "signup" });
}

// Lo que `submitOnboarding` devuelve (payload validado por core). El hook lo
// usa para poblar el user store en `onSuccess`.
const parsedData = {
  displayName: "Mateo",
  mood: ["tranquilo"],
  moodFreeText: undefined,
  interestedModes: ["productividad"],
  a11y: { textSize: "md" as const, highContrast: false, motion: "auto" as const },
};

beforeEach(() => {
  flags.newDesign = false;
  submitOnboarding.mockReset();
  replace.mockClear();
  useUserStore.getState().reset();
  useActiveModeStore.getState().reset();
  useOnboardingStore.getState().reset();
  useCelebrationStore.getState().end();
  useAboutLaterStore.setState({ pending: [] });
});

describe("useCompleteOnboarding", () => {
  it("éxito: submitOnboarding resuelve → flipea onboardingCompleted y setea isCelebrating", async () => {
    seedDraftAuth();
    submitOnboarding.mockResolvedValue(parsedData);

    const { result } = renderHook(() => useCompleteOnboarding(), { wrapper });
    act(() => result.current.complete());

    await waitFor(() => expect(result.current.isCelebrating).toBe(true));
    expect(submitOnboarding).toHaveBeenCalledTimes(1);
    expect(useUserStore.getState().onboardingCompleted).toBe(true);
    // La ventana del outro vive en un store que el layout de /onboarding lee (#180).
    expect(useCelebrationStore.getState().celebrating).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("siembra el modo activo global con el primer modo de interés del onboarding", async () => {
    seedDraftAuth();
    // Primario deliberado distinto del default de marca ('productividad') para que
    // el assert distinga "seteado desde el onboarding" de "fallback derivado".
    submitOnboarding.mockResolvedValue({ ...parsedData, interestedModes: ["estudio", "vida"] });

    const { result } = renderHook(() => useCompleteOnboarding(), { wrapper });
    act(() => result.current.complete());

    await waitFor(() => expect(result.current.isCelebrating).toBe(true));
    expect(useActiveModeStore.getState().mode).toBe("estudio");
  });

  it.each([
    [
      "el servidor falla",
      new ApiError(500, { detail: "duplicate key mateo@example.com" }),
      "No pude guardar tus datos. Probá de nuevo en un rato.",
    ],
    [
      "no hay red",
      new TypeError("Failed to fetch"),
      "No pude guardar tus datos. Fijate si tenés conexión y probá de nuevo.",
    ],
    [
      "la sesión venció",
      new ApiError(401, { detail: "Token inválido" }),
      "Tu sesión venció. Entrá de nuevo para terminar.",
    ],
  ])("si %s, dice qué hacer sin mostrar el error, y no completa", async (_, failure, message) => {
    seedDraftAuth();
    submitOnboarding.mockRejectedValue(failure);

    const { result } = renderHook(() => useCompleteOnboarding(), { wrapper });
    act(() => result.current.complete());

    await waitFor(() => expect(result.current.error).toBe(message));
    expect(useUserStore.getState().onboardingCompleted).toBe(false);
    expect(result.current.isCelebrating).toBe(false);
  });

  it("en el diseño de siempre no queda nada pendiente: ya se le preguntó", async () => {
    submitOnboarding.mockResolvedValue(parsedData);
    seedDraftAuth();
    const { result } = renderHook(() => useCompleteOnboarding(), { wrapper });
    act(() => result.current.complete());
    await waitFor(() => expect(useUserStore.getState().onboardingCompleted).toBe(true));
    expect(useAboutLaterStore.getState().pending).toEqual([]);
  });

  it("sin contar nada de sí, queda pendiente para después; si lo contó, no", async () => {
    flags.newDesign = true;
    submitOnboarding.mockResolvedValue(parsedData);
    seedDraftAuth();
    const short = renderHook(() => useCompleteOnboarding(), { wrapper });
    act(() => short.result.current.complete());
    await waitFor(() => expect(useAboutLaterStore.getState().pending).toEqual(["u1"]));

    useAboutLaterStore.setState({ pending: [] });
    useUserStore.getState().reset();
    seedDraftAuth();
    useOnboardingStore.getState().setMood(["cansado"], "");
    const full = renderHook(() => useCompleteOnboarding(), { wrapper });
    act(() => full.result.current.complete());
    await waitFor(() => expect(useUserStore.getState().onboardingCompleted).toBe(true));
    expect(useAboutLaterStore.getState().pending).toEqual([]);
  });
});
