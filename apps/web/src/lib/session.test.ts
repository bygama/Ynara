import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDraft, saveDraft } from "@/features/chat/drafts";
import { hadPushOn, rememberPush } from "@/features/push/remembered";
import { useUserStore } from "@/stores/user";
import { clearWebSession, handleWebUnauthorized } from "./session";
import { hasSessionEnded } from "./sessionEnded";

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

describe("la sesión que cierra el servidor", () => {
  beforeEach(() => {
    localStorage.clear();
    useUserStore.getState().setAuth({ userId: "u1", token: "t1", refreshToken: "r1" });
    rememberPush("u1", true);
  });
  afterEach(() => {
    useUserStore.getState().reset();
    localStorage.clear();
  });

  it("deja dicho en la entrada que se cerró, y los avisos vuelven al reentrar", () => {
    handleWebUnauthorized();
    expect(useUserStore.getState().token).toBeNull();
    expect(hasSessionEnded()).toBe(true);
    expect(hadPushOn("u1")).toBe(true);
  });

  it("al salir a mano, ninguna de las dos", () => {
    clearWebSession(undefined, { revokeRemote: false });
    expect(hasSessionEnded()).toBe(false);
    expect(hadPushOn("u1")).toBe(false);
  });
});
