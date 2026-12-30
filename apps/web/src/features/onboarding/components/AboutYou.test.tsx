import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

  async function send(text = "música") {
    const user = setup();
    await user.click(screen.getByRole("textbox", { name: "¿Qué es lo que más te interesa?" }));
    await user.paste(text);
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    return user;
  }

  it("si el servidor no pudo guardar todo, lo dice, conserva lo escrito y sigue pendiente", async () => {
    http.post.mockResolvedValue({ facts_saved: 1, facts_failed: 1, facts_skipped: null });
    await send();
    expect(await screen.findByText(/No pude guardar todo/)).toHaveAttribute("role", "alert");
    expect(screen.getByRole("textbox", { name: "¿Qué es lo que más te interesa?" })).toHaveValue(
      "música",
    );
    expect(useAboutLaterStore.getState().pending).toContain("u1");
    expect(screen.queryByText(/Gracias/)).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();

    // El servidor ya no toma el resto: no dice que ya lo tenía todo.
    http.post.mockResolvedValue({
      facts_saved: 0,
      facts_failed: 0,
      facts_skipped: "already_saved",
    });
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect((await screen.findAllByText(/el resto no entró/)).length).toBeGreaterThan(0);
  });

  it("si entra otra cuenta antes de mandarlo, no se guarda en la de ella", async () => {
    http.get.mockImplementation(async () => {
      useUserStore.setState({ userId: "u2", token: "b1" });
      return ME;
    });
    await send();
    await waitFor(() => expect(http.get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(http.post).not.toHaveBeenCalled();
  });

  it("si solo guardó a qué se dedica, también cuenta como guardado", async () => {
    http.post.mockResolvedValue({ facts_saved: 0, facts_failed: 0, facts_skipped: null });
    await send();
    expect((await screen.findAllByText(/Gracias/)).length).toBeGreaterThan(0);
    expect(useAboutLaterStore.getState().pending).toEqual(["u2"]);
  });

  it("si ya lo había contado, no promete que guardó lo nuevo y no lo ofrece más", async () => {
    http.post.mockResolvedValue({
      facts_saved: 0,
      facts_failed: 0,
      facts_skipped: "already_saved",
    });
    await send();
    expect((await screen.findAllByText(/Ya me habías contado/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Gracias/)).toBeNull();
    expect(useAboutLaterStore.getState().pending).toEqual(["u2"]);
  });

  it("con la memoria en pausa no manda nada: lo explica y ofrece sacarla", async () => {
    let paused = true;
    const me = () => ({ ...ME, preferences: { ...ME.preferences, memory_paused: paused } });
    http.get.mockImplementation(async () => me());
    http.patch.mockImplementation(async (_url: string, body: { preferences?: object }) => {
      if (body.preferences) paused = false;
      return me();
    });
    const user = await send();
    expect(await screen.findByText(/Tenés la memoria en pausa/)).toBeInTheDocument();
    expect(http.post).not.toHaveBeenCalled();
    expect(useAboutLaterStore.getState().pending).toContain("u1");

    await user.click(screen.getByRole("button", { name: "Sacar la pausa y guardar" }));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/tu"));
    expect(http.patch).toHaveBeenCalledWith("/v1/users/me", {
      preferences: { memory_paused: false },
    });
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it("si la pausa se puso en el medio, el servidor avisa y tampoco se pierde", async () => {
    http.post.mockResolvedValue({ facts_saved: 0, facts_failed: 0, facts_skipped: "paused" });
    await send();
    expect(await screen.findByText(/Tenés la memoria en pausa/)).toBeInTheDocument();
    expect(useAboutLaterStore.getState().pending).toContain("u1");
  });

  it("si te fuiste antes de que termine, guarda igual y no te mueve de donde estás", async () => {
    let answer: (value: object) => void = () => {};
    http.post.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await send();
    await waitFor(() => expect(http.post).toHaveBeenCalled());
    cleanup();
    answer({});
    await waitFor(() => expect(useAboutLaterStore.getState().pending).toEqual(["u2"]));
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("a quien ya lo contó no se le vuelve a preguntar", async () => {
    useAboutLaterStore.setState({ pending: ["u2"] });
    setup();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/tu"));
    expect(screen.queryByRole("heading", { name: "Contame de vos" })).toBeNull();
  });
});
