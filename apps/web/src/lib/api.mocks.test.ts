import { configureApi } from "@ynara/core/api";
import { logIn, signUp } from "@ynara/core/features/auth";
import { submitOnboarding } from "@ynara/core/features/onboarding";
import { getResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { resetProfileMocks } from "@/features/profile/mocks";
import { handlers } from "./api.mocks";
import { env } from "./env";

/**
 * El alta, el ingreso y el cierre de la bienvenida de verdad (los de `@ynara/core`),
 * contestados por los datos de mentira. El cliente valida lo que recibe: si un mock
 * devuelve algo que no acepta, o falta el de una ruta, la web con mocks no deja
 * crear una cuenta ni entrar.
 */
describe("datos de mentira de la cuenta", () => {
  beforeEach(() => {
    configureApi({
      baseUrl: env.NEXT_PUBLIC_API_URL,
      getToken: () => null,
      fetchImpl: async (input, init) => {
        const response = await getResponse(handlers, new Request(input, init));
        if (!response) throw new Error(`No hay mock para ${input}`);
        return response;
      },
    });
  });

  it("crear una cuenta devuelve una sesión", async () => {
    const session = await signUp({ email: "prueba@ejemplo.com", password: "clave12345abc" });

    expect(session.token).toMatch(/^mock-token-/);
  });

  it("entrar con una cuenta devuelve la sesión y el perfil", async () => {
    const result = await logIn({ email: "prueba@ejemplo.com", password: "clave12345abc" });

    expect(result.token).toMatch(/^mock-token-/);
    // El usuario del mock de perfil (el que guarda `PATCH /v1/users/me`).
    expect(result.user.email).toBe("mateo@ynara.app");
  });

  it("un email que empieza con «nuevo» entra como una cuenta sin onboarding", async () => {
    const result = await logIn({ email: "nuevo@ejemplo.com", password: "clave12345abc" });

    expect(result.user.onboarding_completed).toBe(false);
    expect(result.user.display_name).toBeNull();
    expect(result.user.preferences).toEqual({});
  });

  it("los ajustes guardados vuelven en /v1/auth/me (no se pierden al recargar)", async () => {
    resetProfileMocks();
    const patch = await getResponse(
      handlers,
      new Request(`${env.NEXT_PUBLIC_API_URL}/v1/users/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferences: { hands_free: true, voice_speed: 1.2 } }),
      }),
    );
    expect(patch?.status).toBe(200);

    const result = await logIn({ email: "prueba@ejemplo.com", password: "clave12345abc" });
    expect(result.user.preferences).toMatchObject({ hands_free: true, voice_speed: 1.2 });
    resetProfileMocks();
  });

  it("terminar la bienvenida guarda el perfil", async () => {
    const intake = await submitOnboarding({
      draft: {
        currentStep: "a11y",
        authedUserId: "0193f010-0000-7000-8000-000000000001",
        authedToken: "mock-token-1",
        authedRefreshToken: null,
        authMode: "signup",
        displayName: "Facu",
        mood: [],
        moodFreeText: "",
        interestedModes: ["productividad"],
        dedication: null,
        studyWhat: "",
        workWhat: "",
        purpose: "",
        interests: "",
        a11yTextSize: "md",
        a11yHighContrast: false,
        a11yMotion: "auto",
      },
      a11y: { textSize: "md", highContrast: false, motion: "auto" },
    });

    expect(intake.displayName).toBe("Facu");
  });
});

describe("datos de mentira del chat", () => {
  it('con mode "auto" responde y dice el modo que respondió', async () => {
    const request = new Request(`${env.NEXT_PUBLIC_API_URL}/v1/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hola", mode: "auto" }),
    });

    const response = await getResponse(handlers, request);

    expect(response?.status).toBe(200);
    expect((await response?.json())?.mode).toBe("vida");
  });

  it.each([
    "/v1/chat",
    "/v1/chat/stream",
  ])("%s abre la charla con el id que eligió", async (path) => {
    const id = "3f2b8c1e-7a4d-4e9b-9c55-0d6f1a2b3c4d";
    const request = new Request(`${env.NEXT_PUBLIC_API_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hola", mode: "vida", new_session_id: id }),
    });

    const response = await getResponse(handlers, request);

    expect(await response?.text()).toContain(`"session_id":"${id}"`);
  });
});
