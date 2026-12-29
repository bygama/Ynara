import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@ynara/core/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useUserStore } from "@/stores/user";
import { useAboutLaterStore } from "../aboutLater";

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@ynara/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ynara/core/api")>()),
  api: http,
}));

const { AboutYou } = await import("./AboutYou");

const ISO = "2026-12-29T10:00:00+00:00";
const ME = {
  id: "0193aaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  email: "persona@example.com",
  display_name: "Mateo Luis",
  is_ephemeral: false,
  onboarding_completed: true,
  time_zone: "UTC",
  retention_sensitive_days: 365,
  preferences: {
    interested_modes: ["estudio", "vida"],
    a11y: { text_size: "lg", high_contrast: true, motion: "reduce" },
  },
  created_at: ISO,
  updated_at: ISO,
  has_password: true,
  has_google: false,
};

beforeEach(() => {
  nav.replace.mockReset();
  http.get.mockReset().mockResolvedValue(ME);
  http.post.mockReset().mockResolvedValue({});
  http.patch.mockReset().mockResolvedValue({});
  useUserStore.getState().reset();
  useUserStore.getState().setAuth({ userId: "u1", token: "t1" });
  useAboutLaterStore.setState({ pending: ["u1", "u2"] });
});

function setup() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <AboutYou />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

describe("AboutYou", () => {
  it("manda todo junto, con lo que la cuenta tiene ahora, y no se vuelve a ofrecer", async () => {
    // La sesión se renueva al pedir la cuenta: el envío va con el token nuevo.
    http.get.mockImplementation(async () => {
      useUserStore.getState().setTokens({ token: "t2" });
      return ME;
    });
    const user = setup();
    await user.click(screen.getByRole("checkbox", { name: "Cansado" }));
    await user.click(screen.getByRole("radio", { name: "Estudio" }));
    await user.click(screen.getByRole("textbox", { name: "¿Qué estudiás?" }));
    await user.paste("Ingeniería");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/tu"));
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith(
      "/v1/onboarding",
      {
        display_name: "Mateo Luis",
        interested_modes: ["estudio", "vida"],
        a11y: { text_size: "lg", high_contrast: true, motion: "reduce" },
        mood: ["cansado"],
        mood_free_text: null,
        about: {
          dedication: "estudio",
          study_what: "Ingeniería",
          work_what: "",
          purpose: "",
          interests: "",
        },
      },
      { headers: { Authorization: "Bearer t2" } },
    );
    expect(useAboutLaterStore.getState().pending).toEqual(["u2"]);
    expect(useUserStore.getState().studyWhat).toBe("Ingeniería");
  });

  it("vacío no se manda: gastaría la única vez", async () => {
    const user = setup();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    await user.click(screen.getByRole("textbox", { name: "Algo más" }));
    await user.paste("   ");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
  });

  it("hasta dos: con dos elegidas, las demás se apagan", async () => {
    const user = setup();
    await user.click(screen.getByRole("checkbox", { name: "Cansado" }));
    await user.click(screen.getByRole("checkbox", { name: "Estresado" }));
    expect(screen.getByRole("checkbox", { name: "Tranquilo, con tiempo" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Cansado" })).toBeEnabled();
  });

  it("si falla, dice qué hacer, conserva lo escrito y sigue pendiente", async () => {
    http.post.mockRejectedValue(new ApiError(500, { detail: "traza interna" }));
    const user = setup();
    await user.click(screen.getByRole("textbox", { name: "¿Qué es lo que más te interesa?" }));
    await user.paste("música");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(
      await screen.findByText("No pude guardar tus datos. Probá de nuevo en un rato."),
    ).toHaveAttribute("role", "alert");
    expect(screen.getByRole("textbox", { name: "¿Qué es lo que más te interesa?" })).toHaveValue(
      "música",
    );
    expect(useAboutLaterStore.getState().pending).toContain("u1");
  });

  it("a quien ya lo contó no se le vuelve a preguntar", async () => {
    useAboutLaterStore.setState({ pending: ["u2"] });
    setup();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/tu"));
    expect(screen.queryByRole("heading", { name: "Contame de vos" })).toBeNull();
  });
});
