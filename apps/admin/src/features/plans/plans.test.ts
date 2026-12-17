import { AdminPlanInSchema } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import type { ZodError } from "zod";
import { ApiError } from "@/lib/api";
import { endOfLocalDay, grantPremiumErrorCopy } from "./hooks/useGrantPremium";

describe("Dar Premium", () => {
  it("el día elegido termina a las 23:59:59 locales, como ISO con zona", () => {
    const iso = endOfLocalDay("2027-01-16");
    expect(
      AdminPlanInSchema.safeParse({ email: "ana@ejemplo.com", premium_until: iso }).success,
    ).toBe(true);
    const back = new Date(iso);
    expect([back.getFullYear(), back.getMonth(), back.getDate(), back.getHours()]).toEqual([
      2027, 0, 16, 23,
    ]);
  });

  it("cada fallo dice qué pasó, sin repetir el backend", () => {
    const zod = AdminPlanInSchema.safeParse({ email: "ana", premium_until: null })
      .error as ZodError;
    expect(grantPremiumErrorCopy(zod)).toBe("Revisá el mail.");
    expect(grantPremiumErrorCopy(new ApiError(404, { detail: { code: "user_not_found" } }))).toBe(
      "No hay ninguna cuenta con ese mail.",
    );
    expect(grantPremiumErrorCopy(new ApiError(422, null))).toBe("Revisá el mail y la fecha.");
    expect(grantPremiumErrorCopy(new ApiError(401, null))).toBe(
      "Tu sesión de admin venció. Volvé a entrar.",
    );
    expect(grantPremiumErrorCopy(new Error("red"))).toBe(
      "No pudimos cambiar el plan. Reintentá en un momento.",
    );
  });
});
