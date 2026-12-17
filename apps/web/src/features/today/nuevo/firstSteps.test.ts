import { describe, expect, it } from "vitest";
import { readNaHint, readStepMemo } from "./firstSteps";

describe("readStepMemo", () => {
  it("lee solo los pasos y valores conocidos", () => {
    expect(readStepMemo(JSON.stringify({ charlar: "no", agendar: "done", otro: "no" }))).toEqual({
      charlar: "no",
      agendar: "done",
    });
    expect(readStepMemo(JSON.stringify({ avisos: "quizás" }))).toEqual({});
  });

  it("sin nada guardado o con basura, nada", () => {
    expect(readStepMemo(null)).toEqual({});
    expect(readStepMemo("{")).toEqual({});
    expect(readStepMemo("3")).toEqual({});
  });
});

describe("readNaHint", () => {
  it("lee solo pasos conocidos, en orden", () => {
    expect(readNaHint(JSON.stringify(["avisos", "otro", "calendario"]))).toEqual([
      "calendario",
      "avisos",
    ]);
    expect(readNaHint(null)).toEqual([]);
    expect(readNaHint("{")).toEqual([]);
    expect(readNaHint("{}")).toEqual([]);
  });
});
