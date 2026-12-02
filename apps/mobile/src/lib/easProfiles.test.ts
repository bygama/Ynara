import { describe, expect, it } from "vitest";
import easJson from "../../eas.json";

/**
 * Guard de la dirección de la API en los builds de EAS. El `.env` local no
 * viaja a la nube: si el perfil no define `EXPO_PUBLIC_API_URL`, el build sale
 * con el default de `env.ts` (`http://localhost:8080`) y en un celular la app
 * no puede traer nada. Los perfiles que se instalan fuera de la PC (preview y
 * production) tienen que definirla, con https y sin apuntar a una red local.
 */

type BuildProfile = { env?: Record<string, string>; [key: string]: unknown };

const profiles: Record<string, BuildProfile> = easJson.build;

// localhost, loopback, rangos privados (10/8, 172.16/12, 192.168/16) y link-local.
const LOCAL_NETWORK =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0)/;

function isPublicHttps(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === "https:" && !LOCAL_NETWORK.test(hostname);
}

describe("eas.json — dirección de la API por perfil", () => {
  it.each(["preview", "production"])("el perfil %s apunta a una API pública por https", (name) => {
    const url = profiles[name]?.env?.EXPO_PUBLIC_API_URL;
    expect(url, `falta env.EXPO_PUBLIC_API_URL en el perfil ${name}`).toBeDefined();
    expect(isPublicHttps(url ?? ""), `${url} no es una dirección pública con https`).toBe(true);
  });

  it.each([
    "http://api.ynara.app",
    "https://localhost:8080",
    "https://127.0.0.1:8080",
    "https://10.0.2.2:8080",
    "https://172.20.1.5:8080",
    "https://192.168.1.8:8080",
    "https://169.254.10.10",
  ])("%s no vale como dirección para un build", (url) => {
    expect(isPublicHttps(url)).toBe(false);
  });

  it("una dirección pública fuera de los rangos privados sí vale", () => {
    expect(isPublicHttps("https://172.32.0.1")).toBe(true);
    expect(isPublicHttps("https://api.ynara.app")).toBe(true);
  });
});
