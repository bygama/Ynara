import { beforeEach, describe, expect, it } from "vitest";
import { readDraft, saveDraft } from "@/features/chat/drafts";
import { clearWebSession } from "./session";

describe("clearWebSession", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("borra los borradores del chat: son contenido del usuario", () => {
    saveDraft("a", "algo sin mandar");
    clearWebSession(undefined, { revokeRemote: false });
    expect(readDraft("a")).toBe("");
  });
});
