import { configureApi } from "@ynara/core/api";
import { logIn, signUp } from "@ynara/core/features/auth";
import { getResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { handlers } from "./api.mocks";
import { env } from "./env";

/**
 * El alta y el ingreso de verdad (los de `@ynara/core`), contestados por los datos
 * de mentira. El cliente valida lo que recibe: si un mock devuelve algo que no
 * acepta, la web con mocks no deja crear una cuenta ni entrar.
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
    expect(result.user.email).toBe("mock@ynara.app");
  });
});
