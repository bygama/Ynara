import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAllDrafts,
  clearDraft,
  DRAFT_LIMIT,
  DRAFT_TTL_MS,
  DRAFTS_KEY,
  discardDraft,
  draftIds,
  readDraft,
  saveDraft,
  subscribeToDrafts,
} from "./drafts";

const NOW = 1_800_000_000_000;

beforeEach(() => {
  localStorage.clear();
});

describe("borradores del chat", () => {
  it("guarda lo escrito de una conversación y lo devuelve", () => {
    saveDraft("a", "una idea a medias", NOW);
    expect(readDraft("a", NOW)).toBe("una idea a medias");
    expect(readDraft("b", NOW)).toBe("");
  });

  it("un texto en blanco borra el borrador", () => {
    saveDraft("a", "algo", NOW);
    saveDraft("a", "   ", NOW);
    expect(readDraft("a", NOW)).toBe("");
  });

  it("borrar uno deja los otros", () => {
    saveDraft("a", "uno", NOW);
    saveDraft("b", "dos", NOW);
    clearDraft("a");
    expect(readDraft("a", NOW)).toBe("");
    expect(readDraft("b", NOW)).toBe("dos");
  });

  it("un borrador de hace más de una semana no vuelve", () => {
    saveDraft("a", "viejo", NOW);
    expect(readDraft("a", NOW + DRAFT_TTL_MS + 1)).toBe("");
  });

  it("guarda los más recientes hasta el tope y suelta los más viejos", () => {
    for (let i = 0; i <= DRAFT_LIMIT; i++) saveDraft(`s${i}`, `texto ${i}`, NOW + i);
    expect(readDraft("s0", NOW + DRAFT_LIMIT)).toBe("");
    expect(readDraft("s1", NOW + DRAFT_LIMIT)).toBe("texto 1");
    expect(readDraft(`s${DRAFT_LIMIT}`, NOW + DRAFT_LIMIT)).toBe(`texto ${DRAFT_LIMIT}`);
  });

  it("algo ilegible en el storage no rompe: no hay borrador", () => {
    localStorage.setItem(DRAFTS_KEY, "{no es json");
    expect(readDraft("a", NOW)).toBe("");
    localStorage.setItem(DRAFTS_KEY, JSON.stringify({ a: { text: 3 } }));
    expect(readDraft("a", NOW)).toBe("");
  });

  it("al cerrar la sesión se borran todos", () => {
    saveDraft("a", "uno", NOW);
    clearAllDrafts();
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull();
  });
});

describe("borradores: aviso y conversaciones borradas", () => {
  it("lista las conversaciones con borrador y avisa cuando cambia", () => {
    let calls = 0;
    const unsubscribe = subscribeToDrafts(() => {
      calls += 1;
    });
    saveDraft("a", "uno", NOW);
    expect(draftIds(NOW).has("a")).toBe(true);
    clearDraft("a");
    expect(draftIds(NOW).has("a")).toBe(false);
    expect(calls).toBe(2);
    unsubscribe();
  });

  it("devuelve la misma lista mientras nada cambie", () => {
    saveDraft("a", "uno", NOW);
    expect(draftIds(NOW)).toBe(draftIds(NOW));
  });

  it("el borrador de una conversación borrada no vuelve aunque se intente guardar", () => {
    saveDraft("gone", "algo", NOW);
    discardDraft("gone");
    saveDraft("gone", "lo pendiente al desmontar", NOW);
    expect(readDraft("gone", NOW)).toBe("");
  });
});
