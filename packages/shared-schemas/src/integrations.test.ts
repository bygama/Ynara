import { describe, expect, it } from "vitest";
import { GoogleCalendarConnectRequestSchema, GoogleCalendarStateSchema } from "./integrations";

describe("GoogleCalendarConnectRequestSchema", () => {
  it("acepta un código y rechaza uno vacío o de más de 2048 caracteres", () => {
    expect(GoogleCalendarConnectRequestSchema.safeParse({ code: "4/abc" }).success).toBe(true);
    expect(GoogleCalendarConnectRequestSchema.safeParse({ code: "" }).success).toBe(false);
    expect(GoogleCalendarConnectRequestSchema.safeParse({ code: "x".repeat(2049) }).success).toBe(
      false,
    );
    expect(GoogleCalendarConnectRequestSchema.safeParse({ code: "x".repeat(2048) }).success).toBe(
      true,
    );
  });
});

describe("GoogleCalendarStateSchema", () => {
  it("el estado nunca conectado trae status null", () => {
    const parsed = GoogleCalendarStateSchema.parse({
      available: true,
      connected: false,
      status: null,
      last_synced_at: null,
      imported_count: 0,
    });
    expect(parsed.status).toBeNull();
  });
});
