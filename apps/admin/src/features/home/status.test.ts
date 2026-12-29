import { describe, expect, it } from "vitest";
import type { AdminSystemOutT, SystemLlmProviderT } from "@/features/system/schemas";
import { systemFixture } from "@/fixtures/system";
import { usageFixture } from "@/fixtures/usage";
import { readStatus, statusHeadline } from "./status";

const NOW = Date.parse("2026-12-29T15:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const provider = (over: Partial<SystemLlmProviderT> = {}): SystemLlmProviderT => ({
  name: "principal",
  host: "api.example.com",
  models: [],
  status: "ok",
  last_call: { last_ok_at: ago(5), last_error_at: null, last_error_kind: null },
  ...over,
});

const failed = (kind: "no_credit" | "auth" | "rate_limit", minutes: number) => ({
  last_ok_at: ago(minutes + 60),
  last_error_at: ago(minutes),
  last_error_kind: kind,
});

function system(...providers: SystemLlmProviderT[]): AdminSystemOutT {
  const base = systemFixture();
  return {
    ...base,
    guard: { ...base.guard, is_prod_in_dev: false },
    ai: { ...base.ai, llm: { backend: "api", providers } },
  };
}

const read = (...providers: SystemLlmProviderT[]) =>
  readStatus({ system: system(...providers), now: NOW });

describe("readStatus", () => {
  it("sin problemas no inventa nada para mirar", () => {
    const status = read(provider());
    expect(status.issues).toEqual([]);
    expect(status.creditUnknown).toBe(false);
    expect(status.singleProvider).toBe(true);
  });

  it("sin saldo sigue avisando aunque el proveedor responda y haya pasado un día", () => {
    const { issues, nodes } = read(provider({ last_call: failed("no_credit", 60 * 24) }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.title).toBe("La IA principal se quedó sin saldo");
    expect(issues[0]?.body).toContain("No hay una de respaldo");
    expect(nodes.find((n) => n.label === "IA principal")?.state).toBe("bad");
  });

  it("deja de avisar cuando después hubo una respuesta buena", () => {
    const last_call = {
      last_ok_at: ago(1),
      last_error_at: ago(30),
      last_error_kind: "no_credit" as const,
    };
    expect(read(provider({ last_call })).issues).toEqual([]);
  });

  it("un error pasajero avisa solo durante la primera hora", () => {
    expect(read(provider({ last_call: failed("rate_limit", 20) })).issues).toHaveLength(1);
    expect(read(provider({ last_call: failed("rate_limit", 90) })).issues).toEqual([]);
  });

  it("dice qué hace la de respaldo según ande o no", () => {
    const main = provider({ last_call: failed("no_credit", 5) });
    const backup = provider({ name: "respaldo" });
    expect(read(main, backup).issues[0]?.body).toContain("Mientras tanto contesta la de respaldo");
    expect(read(main, { ...backup, status: "down" }).issues[0]?.body).toContain(
      "La de respaldo tampoco anda",
    );
  });

  it("no promete una de respaldo que nunca contestó", () => {
    const main = provider({ last_call: failed("no_credit", 5) });
    const body = read(main, provider({ name: "respaldo", last_call: null })).issues[0]?.body;
    expect(body).toContain("no sabemos si anda");
    expect(body).not.toContain("Mientras tanto contesta");
  });

  it("sin una respuesta buena registrada, el saldo es desconocido", () => {
    expect(read(provider({ last_call: undefined })).creditUnknown).toBe(true);
    expect(read(provider({ last_call: null })).creditUnknown).toBe(true);
  });

  it("sin ningún proveedor cargado avisa: no es una IA de prueba", () => {
    const status = read();
    expect(status.issues[0]?.title).toBe("No hay una IA cargada");
    expect(status.fakeAi).toBe(false);
  });

  it("suma el gasto cuando se acerca al presupuesto", () => {
    const usage = usageFixture(30);
    const { issues } = readStatus({
      system: system(provider()),
      usage: { ...usage, month: { ...usage.month, cost_micros: 90_000_000 } },
      now: NOW,
    });
    expect(issues.map((i) => i.href)).toEqual(["/gasto"]);
  });

  it("avisa también si lo que cruza el umbral son las llamadas sin costo informado", () => {
    const usage = usageFixture(30);
    const month = { ...usage.month, cost_micros: 70_000_000, estimated_cost_micros: 15_000_000 };
    const { issues } = readStatus({
      system: system(provider()),
      usage: { ...usage, month },
      now: NOW,
    });
    expect(issues[0]?.title).toContain("podría acercarse");
  });
});

it("el título dice cuántas cosas hay", () => {
  expect([0, 1, 2, 7].map((n) => statusHeadline(n))).toEqual([
    "Está todo andando",
    "Hay una cosa para mirar",
    "Hay dos cosas para mirar",
    "Hay 7 cosas para mirar",
  ]);
  expect(statusHeadline(0, false)).toBe("Todo responde, pero falta un dato");
});
