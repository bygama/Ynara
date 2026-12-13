import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, buildSecurityHeaders } from "./securityHeaders";

describe("securityHeaders", () => {
  it("genera CSP estricta en producción limitada al origin de la API", () => {
    const csp = buildContentSecurityPolicy({
      apiUrl: "https://api.ynara.app/v1",
      isProduction: true,
    });

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("connect-src 'self' https://api.ynara.app");
    expect(csp).toContain("img-src 'self' data: blob:");
    // El audio de la voz se reproduce desde un blob: armado en el front; nada de data:.
    expect(csp).toContain("media-src 'self' blob:;");
    expect(csp).toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("ws:");
  });

  it("permite unsafe-eval y websockets solo fuera de producción", () => {
    const csp = buildContentSecurityPolicy({
      apiUrl: "http://localhost:8080",
      isProduction: false,
    });

    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' http://localhost:8080 ws: wss:");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });

  it("ignora API URLs inválidas, vacías o con esquemas no HTTP", () => {
    for (const apiUrl of ["javascript:alert(1)", "no-es-una-url", undefined]) {
      const csp = buildContentSecurityPolicy({ apiUrl, isProduction: true });
      expect(csp).toContain("connect-src 'self';");
      expect(csp).not.toContain("javascript:");
    }
  });

  it("incluye HSTS y cabeceras estándar en producción", () => {
    const headers = buildSecurityHeaders({
      apiUrl: "https://api.ynara.app",
      isProduction: true,
    });
    const byKey = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(byKey["X-Frame-Options"]).toBe("DENY");
    expect(byKey["X-Content-Type-Options"]).toBe("nosniff");
    expect(byKey["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(byKey["Permissions-Policy"]).toBe("camera=(), microphone=(self), geolocation=()");
    expect(byKey["Strict-Transport-Security"]).toBe("max-age=63072000; includeSubDomains; preload");
  });

  it("omite HSTS en desarrollo para no bloquear http://localhost", () => {
    const headers = buildSecurityHeaders({
      apiUrl: "http://localhost:8080",
      isProduction: false,
    });

    expect(headers.some((h) => h.key === "Strict-Transport-Security")).toBe(false);
  });

  describe("Google Identity Services (ADR-032 D7)", () => {
    const base = { apiUrl: "https://api.ynara.app", isProduction: true };

    it("sin Client ID, o vacío, la CSP queda igual que antes", () => {
      const before = buildContentSecurityPolicy(base);
      // La CSP de producción de antes de Google, literal.
      expect(before).toBe(
        "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; " +
          "object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; " +
          "connect-src 'self' https://api.ynara.app; upgrade-insecure-requests",
      );
      expect(buildContentSecurityPolicy({ ...base, googleClientId: undefined })).toBe(before);
      expect(buildContentSecurityPolicy({ ...base, googleClientId: "  " })).toBe(before);
      expect(before).not.toContain("accounts.google.com");
      expect(before).not.toContain("frame-src");
    });

    it("con Client ID suma solo los orígenes de Google que pide el botón", () => {
      const csp = buildContentSecurityPolicy({ ...base, googleClientId: "id.apps.example" });

      expect(csp).toContain(
        "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client;",
      );
      expect(csp).toContain(
        "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style;",
      );
      expect(csp).toContain(
        "connect-src 'self' https://api.ynara.app https://accounts.google.com/gsi/;",
      );
      // `frame-src` es nueva: repite 'self' para no perder lo que daba `default-src`.
      expect(csp).toContain("frame-src 'self' https://accounts.google.com/gsi/");
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      // Nada de Google fuera de esas cuatro directivas.
      for (const directive of ["img-src", "font-src", "media-src", "default-src"]) {
        const value = csp.split("; ").find((d) => d.startsWith(directive));
        expect(value).not.toContain("google");
      }
    });

    it("Referrer-Policy: no-referrer-when-downgrade solo en desarrollo y con Client ID", () => {
      const referrer = (options: Parameters<typeof buildSecurityHeaders>[0]) =>
        buildSecurityHeaders(options).find((h) => h.key === "Referrer-Policy")?.value;

      expect(referrer({ isProduction: false, googleClientId: "id" })).toBe(
        "no-referrer-when-downgrade",
      );
      expect(referrer({ isProduction: true, googleClientId: "id" })).toBe(
        "strict-origin-when-cross-origin",
      );
      expect(referrer({ isProduction: false })).toBe("strict-origin-when-cross-origin");
    });

    it("no agrega Cross-Origin-Opener-Policy", () => {
      const headers = buildSecurityHeaders({ ...base, googleClientId: "id" });
      expect(headers.some((h) => h.key === "Cross-Origin-Opener-Policy")).toBe(false);
    });
  });
});

describe("popup de Google Calendar (ADR-041)", () => {
  it("no pone Cross-Origin-Opener-Policy: el popup de GIS necesita hablar con la ventana que lo abrió", () => {
    const keys = buildSecurityHeaders({ googleClientId: "x.apps.googleusercontent.com" }).map((h) =>
      h.key.toLowerCase(),
    );
    expect(keys).not.toContain("cross-origin-opener-policy");
  });
});
