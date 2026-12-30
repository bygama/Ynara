import type { Suggestion } from "@ynara/shared-schemas";
import { describe, expect, it } from "vitest";
import type { DayEvent, DayReminder } from "@/features/agenda/nuevo/day";
import {
  FIRST_STEPS_DAYS,
  inFirstDays,
  isAdvice,
  mayShowStep,
  type NowPick,
  nowPhrase,
  pickFirstStep,
  pickNow,
  type StepSignals,
} from "./ahora";

const NOW = new Date(2026, 11, 13, 10, 0);
const DAY = 24 * 60 * 60 * 1000;

describe("inFirstDays", () => {
  it("sin el dato todavía, no se sabe; sin cuenta o con basura, no", () => {
    expect(inFirstDays(undefined, NOW)).toBeNull();
    expect(inFirstDays(null, NOW)).toBe(false);
    expect(inFirstDays("ayer", NOW)).toBe(false);
  });

  it(`cuenta ${FIRST_STEPS_DAYS} días desde que se creó la cuenta`, () => {
    const born = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
    expect(inFirstDays(born(DAY), NOW)).toBe(true);
    expect(inFirstDays(born(FIRST_STEPS_DAYS * DAY - 1), NOW)).toBe(true);
    expect(inFirstDays(born(FIRST_STEPS_DAYS * DAY), NOW)).toBe(false);
  });
});

const all = (signal: StepSignals[keyof StepSignals]): StepSignals => ({
  charlar: signal,
  agendar: signal,
  calendario: signal,
  avisos: signal,
});

describe("pickFirstStep", () => {
  it("ofrece el primero que falta, en orden", () => {
    expect(pickFirstStep(all("pending"), {})).toEqual({ step: "charlar", deciding: false });
    expect(pickFirstStep({ ...all("pending"), charlar: "done" }, {})).toEqual({
      step: "agendar",
      deciding: false,
    });
  });

  it("lo descartado o hecho antes no vuelve aunque el dato diga que falta", () => {
    expect(pickFirstStep(all("pending"), { charlar: "no", agendar: "done" }).step).toBe(
      "calendario",
    );
  });

  it("lo que no aplica se saltea", () => {
    expect(
      pickFirstStep({ charlar: "done", agendar: "done", calendario: "na", avisos: "pending" }, {})
        .step,
    ).toBe("avisos");
  });

  it("sin el dato de un paso anterior, espera en vez de saltar al siguiente", () => {
    expect(pickFirstStep({ ...all("pending"), charlar: null }, {})).toEqual({
      step: null,
      deciding: true,
    });
    // Un paso ya descartado no hace esperar.
    expect(pickFirstStep({ ...all("pending"), charlar: null }, { charlar: "no" }).step).toBe(
      "agendar",
    );
  });

  it("con todo hecho o descartado, no hay paso", () => {
    expect(pickFirstStep(all("done"), {})).toEqual({ step: null, deciding: false });
    expect(
      pickFirstStep(all("pending"), {
        charlar: "no",
        agendar: "no",
        calendario: "done",
        avisos: "no",
      }),
    ).toEqual({ step: null, deciding: false });
  });
});

const prep: Suggestion = {
  id: "0193c002-0000-4000-8000-000000000001",
  title: "Preparate para Revisar briefs",
  why: "Es una de tus próximas prioridades agendadas.",
  mode: null,
};
const advice: Suggestion = {
  id: "0193c002-0000-4000-8000-000000000002",
  title: "Armá la lista de hoy",
  why: "Lo elegiste para agendar, recordar y ejecutar.",
  mode: "productividad",
};

describe("isAdvice", () => {
  it("el consejo trae modo; lo de preparar un pendiente, no", () => {
    expect(isAdvice(advice)).toBe(true);
    expect(isAdvice(prep)).toBe(false);
  });
});

describe("pickNow", () => {
  const base: Parameters<typeof pickNow>[0] = {
    agendaError: false,
    agendaReady: true,
    firstStep: { step: null, deciding: false },
    push: { show: false, deciding: false },
    suggestions: [],
    dismissed: new Set(),
    dayFree: true,
    busyNow: false,
    quiet: false,
  };
  const kind = (over: Partial<typeof base>): NowPick["kind"] => pickNow({ ...base, ...over }).kind;

  it("la agenda manda: si falla, error; si no llegó, espera", () => {
    expect(kind({ agendaError: true, firstStep: { step: "charlar", deciding: false } })).toBe(
      "error",
    );
    expect(kind({ agendaReady: false })).toBe("loading");
    expect(kind({ firstStep: { step: null, deciding: true } })).toBe("loading");
  });

  it("el primer paso va antes que los avisos y las sugerencias", () => {
    expect(
      pickNow({
        ...base,
        firstStep: { step: "agendar", deciding: false },
        push: { show: true, deciding: false },
        suggestions: [prep],
      }),
    ).toEqual({ kind: "step", step: "agendar" });
  });

  it("con algo en curso o por empezar, el paso cede y el «Ahora» dice lo del momento", () => {
    expect(kind({ firstStep: { step: "calendario", deciding: false }, busyNow: true })).toBe(
      "line",
    );
  });

  it("después de un «Ahora no» a un paso, ni pasos ni avisos; lo concreto del día, sí", () => {
    const quiet = {
      quiet: true,
      firstStep: { step: "agendar" as const, deciding: false },
      push: { show: true, deciding: false },
    };
    expect(kind({ ...quiet, suggestions: [prep, advice] })).toBe("suggestion");
    expect(kind({ ...quiet, suggestions: [advice] })).toBe("advice");
    expect(kind({ ...quiet, suggestions: [] })).toBe("line");
    expect(kind({ ...quiet, agendaReady: false })).toBe("loading");
  });

  it("los avisos van antes que la sugerencia; mientras se decide, espera", () => {
    expect(kind({ push: { show: true, deciding: false }, suggestions: [prep] })).toBe("push");
    expect(kind({ push: { show: false, deciding: true }, suggestions: [prep] })).toBe("loading");
  });

  it("lo de preparar un pendiente le gana al consejo, aunque venga después", () => {
    expect(pickNow({ ...base, suggestions: [advice, prep] })).toEqual({
      kind: "suggestion",
      suggestion: prep,
    });
  });

  it("el consejo, solo con el día libre; con algo por delante, la frase del momento", () => {
    expect(pickNow({ ...base, suggestions: [advice] })).toEqual({
      kind: "advice",
      suggestion: advice,
    });
    expect(kind({ suggestions: [advice], dayFree: false })).toBe("line");
  });

  it("lo descartado no vuelve en la visita", () => {
    expect(kind({ suggestions: [prep, advice], dismissed: new Set([prep.id]) })).toBe("advice");
    expect(kind({ suggestions: [advice], dismissed: new Set([advice.id]) })).toBe("line");
  });
});

const ev = (title: string, h: number, m: number, mins: number, allDay = false): DayEvent => {
  const start = new Date(2026, 11, 13, h, m);
  return {
    key: title,
    id: title,
    title,
    start,
    end: new Date(start.getTime() + mins * 60_000),
    at: start,
    allDay,
    mode: null,
    location: null,
    recurring: false,
    master: {} as DayEvent["master"],
  };
};
const rem = (text: string, h: number, done = false): DayReminder => ({
  id: text,
  series: text,
  text,
  at: new Date(2026, 11, 13, h, 0),
  done,
});

describe("nowPhrase", () => {
  it("lo que está pasando, como siempre", () => {
    // La fila de arriba ya dice cuál: la frase dice hasta cuándo.
    expect(nowPhrase([ev("Clase", 9, 30, 60)], [], NOW)).toBe("Hasta las 10:30.");
  });

  it("«libre hasta» toma lo primero que viene, evento o recordatorio", () => {
    expect(nowPhrase([ev("Cena", 20, 0, 60)], [rem("Llamar a Sofi", 15)], NOW)).toBe(
      "Tenés libre hasta las 15.",
    );
    expect(nowPhrase([], [rem("Llamar a Sofi", 18)], NOW)).toBe("Tenés libre hasta las 18.");
  });

  it("«ya pasó todo» solo si no queda nada de ninguno", () => {
    expect(nowPhrase([ev("Reunión", 9, 0, 30)], [rem("Llamar a Sofi", 18)], NOW)).toBe(
      "Tenés libre hasta las 18.",
    );
    expect(nowPhrase([ev("Reunión", 9, 0, 30)], [rem("Llamar a Sofi", 18, true)], NOW)).toBe(
      "Ya pasó todo lo de hoy.",
    );
  });

  it("lo de día entero no se dice «nada agendado»", () => {
    expect(nowPhrase([ev("Feriado", 0, 0, 1440, true)], [], NOW)).toBe("Nada con hora por hoy.");
    expect(nowPhrase([], [], NOW)).toBe("Hoy no tenés nada agendado.");
  });
});

describe("mayShowStep", () => {
  it("con algún paso sin resolver, puede entrar uno", () => {
    expect(mayShowStep({}, [])).toBe(true);
    expect(mayShowStep({ charlar: "done", agendar: "no" }, [])).toBe(true);
  });

  it("lo que la última vez no aplicaba no cuenta: no se reserva un alto que no se usa", () => {
    // Agendar descartado, nada por delante (avisos sin aplicar) y sin Google.
    expect(mayShowStep({ charlar: "done", agendar: "no" }, ["calendario", "avisos"])).toBe(false);
    expect(mayShowStep({ charlar: "done", agendar: "no", calendario: "done" }, ["avisos"])).toBe(
      false,
    );
  });
});
