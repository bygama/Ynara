import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StateStorage } from "zustand/middleware";
import { type ChatAccount, TURN_GRACE_MS } from "./persistence";
import { createChatStore } from "./store";

/**
 * El historial con más de un escritor: dos stores de verdad sobre el mismo almacenamiento.
 * El aviso de que la otra escribió (`storage`) llega cuando el test quiere (`sync`), así se
 * prueba también lo que pasa si una escribe antes de enterarse.
 */

const KEY = "ynara.chat";
let disk: string | null = null;
const shared: StateStorage = {
  getItem: () => disk,
  setItem: (_name, value) => {
    disk = value;
  },
  removeItem: () => {
    disk = null;
  },
};
type Tab = ReturnType<typeof createChatStore>;
const openTab = (account?: ChatAccount) => createChatStore(shared, account);
const sync = (...tabs: Tab[]) => {
  for (const tab of tabs) void tab.persist.rehydrate();
};

const thread = (tab: Tab, id: string) =>
  (tab.getState().messages[id] ?? []).map((m) => `${m.text} [${m.status}]`);
const savedState = () => JSON.parse(disk ?? "null")?.state;
const savedThread = (id: string) =>
  ((savedState()?.messages[id] ?? []) as { text: string; status: string }[]).map(
    (m) => `${m.text} [${m.status}]`,
  );

/** Una pregunta en camino, como la abre la web: sale, y el backend la acepta. */
function ask(tab: Tab, id: string, text: string) {
  const chat = tab.getState();
  const question = chat.appendUserMessage(id, text);
  const answer = chat.startAssistantStream(id, question);
  return {
    question,
    answer,
    accept: (savedIn = "b-1") => chat.acceptAssistantStream(id, question, answer, savedIn),
    token: (delta: string) => chat.appendStreamDelta(id, answer, delta),
    finish: () => chat.finishAssistantStream(id, answer, { finishReason: "stop" }),
  };
}

function exchange(tab: Tab, id: string, question: string, answer: string) {
  const turn = ask(tab, id, question);
  turn.accept();
  turn.token(answer);
  turn.finish();
  return turn;
}

beforeEach(() => {
  disk = null;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});
const tick = () => vi.advanceTimersByTime(1000);

describe("la misma charla en dos pestañas", () => {
  function both() {
    const a = openTab();
    const id = a.getState().createSession("vida");
    const b = openTab();
    return { a, b, id };
  }

  it("quedan las dos respuestas, en el mismo orden, en las dos y en lo guardado", () => {
    const { a, b, id } = both();
    const fromA = ask(a, id, "pregunta A");
    tick();
    const fromB = ask(b, id, "pregunta B");
    fromA.accept();
    fromB.accept();
    fromA.token("respuesta A");
    fromB.token("respuesta B");
    fromA.finish();
    // `b` cierra sin haberse enterado de la respuesta de `a`.
    fromB.finish();
    sync(a, b);
    const all = [
      "pregunta A [done]",
      "respuesta A [done]",
      "pregunta B [done]",
      "respuesta B [done]",
    ];
    expect(thread(a, id)).toEqual(all);
    expect(thread(b, id)).toEqual(all);
    expect(savedThread(id)).toEqual(all);
  });

  it("un turno que falla en una no se lleva la respuesta de la otra", () => {
    const { a, b, id } = both();
    const fromA = ask(a, id, "pregunta A");
    tick();
    const fromB = ask(b, id, "pregunta B");
    fromA.accept();
    fromA.token("respuesta A");
    fromA.finish();
    b.getState().failAssistantStream(id, fromB.answer, "rate_limited");
    sync(a, b);
    const all = ["pregunta A [done]", "respuesta A [done]", "pregunta B [error]"];
    expect(thread(a, id)).toEqual(all);
    expect(thread(b, id)).toEqual(all);
    expect(savedThread(id)).toEqual(all);
  });

  it("lo que va llegando no se pisa con lo guardado, aunque la otra escriba seguido", () => {
    const { a, b, id } = both();
    const turn = ask(a, id, "hola");
    turn.accept();
    turn.token("lo que ya llegó");
    sync(b);
    b.getState().createSession("vida");
    sync(a);
    b.getState().createSession("vida");
    sync(a);
    expect(thread(a, id)).toEqual(["hola [done]", "lo que ya llegó [streaming]"]);
    turn.finish();
    sync(b);
    expect(thread(b, id)).toEqual(["hola [done]", "lo que ya llegó [done]"]);
  });

  it("editar en una reemplaza en las dos, y lo descartado no vuelve con la próxima escritura", () => {
    const { a, b, id } = both();
    const first = exchange(a, id, "la de antes", "respuesta de antes");
    exchange(a, id, "segunda", "respuesta segunda");
    sync(b);
    tick();
    const chat = a.getState();
    chat.rewindToUserMessage(id, first.question, "la editada");
    // `b` escribe con el hilo viejo en memoria, sin haberse enterado.
    b.getState().renameSession(id, "Otro nombre");
    sync(a, b);
    expect(thread(a, id)).toEqual(["la editada [sending]"]);
    expect(thread(b, id)).toEqual(["la editada [sending]"]);
    const answer = chat.startAssistantStream(id, first.question);
    chat.acceptAssistantStream(id, first.question, answer, "b-1");
    chat.appendStreamDelta(id, answer, "respuesta nueva");
    chat.finishAssistantStream(id, answer, { finishReason: "stop" });
    b.getState().createSession("vida");
    sync(a, b);
    for (const tab of [a, b]) {
      expect(thread(tab, id)).toEqual(["la editada [done]", "respuesta nueva [done]"]);
      expect(tab.getState().sessions[id]?.title).toBe("Otro nombre");
    }
  });

  it("si el backend rechaza el reemplazo, lo descartado vuelve en las dos", () => {
    const { a, b, id } = both();
    const first = exchange(a, id, "primera", "respuesta");
    sync(b);
    const previous = a.getState().messages[id] ?? [];
    a.getState().rewindToUserMessage(id, first.question, "editada");
    sync(b);
    expect(thread(b, id)).toEqual(["editada [sending]"]);
    a.getState().undoRewind(id, previous, "editada", "session_ended");
    sync(b);
    b.getState().createSession("vida");
    sync(a, b);
    const all = ["primera [done]", "respuesta [done]", "editada [error]"];
    expect(thread(a, id)).toEqual(all);
    expect(thread(b, id)).toEqual(all);
  });

  it("el lugar vacío de una respuesta que no llegó no vuelve de lo guardado", () => {
    const { a, b, id } = both();
    const turn = ask(a, id, "hola");
    turn.accept();
    sync(b);
    a.getState().cancelAssistantStream(id, turn.answer, { savedIn: "b-1" });
    b.getState().createSession("vida");
    sync(a, b);
    expect(thread(a, id)).toEqual(["hola [error]"]);
    expect(thread(b, id)).toEqual(["hola [error]"]);
  });

  it("cambiarle el nombre en una y fijarla en la otra: quedan las dos cosas", () => {
    const { a, b, id } = both();
    a.getState().renameSession(id, "Viaje");
    b.getState().setSessionPinned(id, true);
    sync(a, b);
    for (const tab of [a, b]) {
      expect(tab.getState().sessions[id]).toMatchObject({ title: "Viaje", pinned: true });
    }
  });
});

describe("charlas que una pestaña no vio", () => {
  it("una nueva con su turno en curso sigue acá aunque la otra escriba sin conocerla", () => {
    const a = openTab();
    a.getState().createSession("vida");
    const b = openTab();
    const id = a.getState().createSession("vida");
    const turn = ask(a, id, "hola");
    b.getState().createSession("estudio");
    sync(a);
    expect(thread(a, id)).toEqual(["hola [done]", " [streaming]"]);
    turn.accept();
    turn.token("acá estoy");
    turn.finish();
    sync(b);
    expect(thread(b, id)).toEqual(["hola [done]", "acá estoy [done]"]);
    expect(Object.keys(savedState().sessions)).toHaveLength(3);
  });

  it("una de la que lo guardado no dice nada tampoco se va", () => {
    const a = openTab();
    const before = disk;
    const id = a.getState().createSession("vida");
    const turn = ask(a, id, "hola");
    disk = before;
    sync(a);
    turn.accept();
    turn.token("sigue");
    turn.finish();
    expect(thread(a, id)).toEqual(["hola [done]", "sigue [done]"]);
    expect(savedThread(id)).toEqual(["hola [done]", "sigue [done]"]);
  });

  it("una borrada no vuelve con la escritura de otra que todavía la tenía, y deshacer sí", () => {
    const a = openTab();
    const id = a.getState().createSession("vida");
    exchange(a, id, "hola", "buenas");
    const b = openTab();
    const { sessions, messages } = a.getState();
    a.getState().deleteSession(id);
    b.getState().createSession("vida");
    sync(a, b);
    expect(a.getState().sessions[id]).toBeUndefined();
    expect(b.getState().sessions[id]).toBeUndefined();
    expect(savedState().messages[id]).toBeUndefined();

    // «Deshacer» repone lo mismo en el store (`deleteWithUndo`).
    a.setState((s) => ({
      sessions: { ...s.sessions, [id]: sessions[id] as (typeof sessions)[string] },
      messages: { ...s.messages, [id]: messages[id] ?? [] },
    }));
    sync(b);
    b.getState().createSession("vida");
    sync(a, b);
    for (const tab of [a, b]) expect(thread(tab, id)).toEqual(["hola [done]", "buenas [done]"]);
  });

  it("las marcas de lo borrado tienen tope: quedan las últimas", () => {
    const a = openTab();
    const id = a.getState().createSession("vida");
    let last = "";
    for (let i = 0; i < 520; i += 1) {
      vi.advanceTimersByTime(1);
      last = a.getState().createSession("vida");
      a.getState().deleteSession(last);
    }
    expect(Object.keys(savedState().gone)).toHaveLength(500);
    expect(savedState().gone[last]).toBeGreaterThan(0);
    expect(savedState().sessions[id]).toBeDefined();
  });

  it("vaciar las charlas vacía lo guardado, también lo que esta pestaña no había visto", () => {
    const a = openTab();
    const b = openTab();
    const id = b.getState().createSession("vida");
    a.getState().reset();
    expect(savedState().sessions[id]).toBeUndefined();
    expect(savedState().messages).toEqual({});
  });
});

describe("una pestaña que se abre con un turno en curso en otra", () => {
  function midTurn() {
    const a = openTab();
    const id = a.getState().createSession("vida");
    const turn = ask(a, id, "hola");
    return { a, id, turn };
  }

  it("no ofrece reintentar mientras se responde, y muestra la respuesta cuando llega", () => {
    const { id, turn } = midTurn();
    const early = openTab();
    expect(thread(early, id)).toEqual(["hola [sending]"]);
    turn.accept("b-9");
    const b = openTab();
    expect(thread(b, id)).toEqual(["hola [done]", " [streaming]"]);
    turn.token("listo");
    turn.finish();
    sync(b, early);
    for (const tab of [b, early]) {
      expect(thread(tab, id)).toEqual(["hola [done]", "listo [done]"]);
      expect(tab.getState().messages[id]?.[0]).not.toHaveProperty("replaceOnResend");
    }
  });

  it("pasado el plazo se da por muerto, y reintentar reemplaza el turno que guardó el backend", () => {
    const { id, turn } = midTurn();
    turn.accept("b-9");
    const b = openTab();
    vi.advanceTimersByTime(TURN_GRACE_MS);
    sync(b);
    expect(b.getState().messages[id]).toEqual([
      expect.objectContaining({ text: "hola", status: "error", replaceOnResend: "b-9" }),
    ]);
    // Si al final no estaba muerto, lo que escribe la otra gana.
    turn.token("tarde");
    turn.finish();
    b.getState().createSession("vida");
    sync(b);
    expect(thread(b, id)).toEqual(["hola [done]", "tarde [done]"]);
  });

  it("reintentar uno que se dio por muerto no deja su lugar vacío en lo guardado", () => {
    const { id, turn } = midTurn();
    turn.accept("b-9");
    vi.advanceTimersByTime(TURN_GRACE_MS);
    const b = openTab();
    b.getState().setMessageStatus(id, turn.question, "sending");
    const answer = b.getState().startAssistantStream(id, turn.question);
    b.getState().acceptAssistantStream(id, turn.question, answer, "b-9");
    b.getState().appendStreamDelta(id, answer, "ahora sí");
    b.getState().finishAssistantStream(id, answer, { finishReason: "stop" });
    expect(savedThread(id)).toEqual(["hola [done]", "ahora sí [done]"]);
    expect(thread(openTab(), id)).toEqual(["hola [done]", "ahora sí [done]"]);
  });

  it("un turno propio que tarda más que el plazo no se da por muerto", () => {
    const { a, id, turn } = midTurn();
    turn.accept();
    vi.advanceTimersByTime(TURN_GRACE_MS * 2);
    sync(a);
    expect(thread(a, id)).toEqual(["hola [done]", " [streaming]"]);
  });

  it("reintentar una pregunta vieja también cuenta como recién salida", () => {
    const { a, id, turn } = midTurn();
    a.getState().failAssistantStream(id, turn.answer, "rate_limited");
    vi.advanceTimersByTime(TURN_GRACE_MS * 3);
    a.getState().setMessageStatus(id, turn.question, "sending");
    expect(thread(openTab(), id)).toEqual(["hola [sending]"]);
  });
});

describe("las charlas llevan dueño", () => {
  /** Una pestaña con su cuenta en memoria; `onDisk` es la que quedó guardada. */
  let onDisk: string | null = null;
  function tabOf(user: string | null) {
    const me = { user };
    const tab = openTab({ current: () => me.user, saved: () => onDisk });
    return { tab, me };
  }
  beforeEach(() => {
    onDisk = "ana";
  });

  it("no escribe si la cuenta guardada ya es otra, y al enterarse suelta lo de la anterior", () => {
    const { tab, me } = tabOf("ana");
    const id = tab.getState().createSession("vida");
    const turn = ask(tab, id, "secreto de ana");
    onDisk = "beto";
    disk = JSON.stringify({ state: { sessions: {}, messages: {}, owner: "beto" }, version: 0 });
    const ofBeto = disk;
    turn.accept();
    turn.token("para ana");
    turn.finish();
    expect(disk).toBe(ofBeto);
    // El aviso de las charlas antes que el de la cuenta: tampoco se escribe nada.
    sync(tab);
    tab.getState().renameSession(id, "de ana");
    expect(disk).toBe(ofBeto);
    me.user = "beto";
    sync(tab);
    expect(tab.getState().sessions).toEqual({});
    tab.getState().createSession("vida");
    expect(disk).not.toContain("ana");
    expect(savedState().owner).toBe("beto");
  });

  it("un cambio después del cambio de cuenta, antes de releer, no se guarda", () => {
    const { tab, me } = tabOf("ana");
    const id = tab.getState().createSession("vida");
    const turn = ask(tab, id, "secreto de ana");
    const before = disk;
    onDisk = "beto";
    me.user = "beto";
    tab.getState().cancelAssistantStream(id, turn.answer);
    expect(disk).toBe(before);
  });

  it("lo guardado de otra cuenta no se lee", () => {
    const { tab } = tabOf("ana");
    const id = tab.getState().createSession("vida");
    tab.getState().appendUserMessage(id, "secreto de ana");
    onDisk = "beto";
    const { tab: other } = tabOf("beto");
    expect(other.getState().sessions).toEqual({});
    other.getState().createSession("vida");
    expect(disk).not.toContain("secreto de ana");
  });

  const unowned = () =>
    JSON.stringify({
      state: {
        sessions: { s: { id: "s", mode: "vida", createdAt: 1, updatedAt: 1 } },
        messages: { s: [{ id: "q", role: "user", text: "de antes", status: "done" }] },
      },
      version: 0,
    });

  it("lo guardado sin dueño se adopta al abrir la app con la sesión abierta", () => {
    disk = unowned();
    const { tab } = tabOf("ana");
    expect(thread(tab, "s")).toEqual(["de antes [done]"]);
    tab.getState().createSession("vida");
    expect(savedState().owner).toBe("ana");
    expect(savedThread("s")).toEqual(["de antes [done]"]);
  });

  it("sin sesión abierta no se sabe de quién es: se borra y no aparece al entrar", () => {
    disk = unowned();
    onDisk = null;
    const { tab, me } = tabOf(null);
    expect(tab.getState().sessions).toEqual({});
    expect(disk).toBeNull();
    onDisk = "beto";
    me.user = "beto";
    sync(tab);
    expect(tab.getState().sessions).toEqual({});
  });

  it("lo guardado sin dueño no se adopta en un cambio de cuenta", () => {
    const { tab, me } = tabOf("ana");
    tab.getState().createSession("vida");
    disk = unowned();
    onDisk = "beto";
    me.user = "beto";
    sync(tab);
    expect(tab.getState().sessions).toEqual({});
  });
});

describe("con un almacenamiento asincrónico (mobile)", () => {
  it("guarda lo que hay en memoria, sin dueño, y al abrir asienta el turno cortado", async () => {
    const asynchronous: StateStorage = {
      getItem: async () => disk,
      setItem: async (_name, value) => {
        disk = value;
      },
      removeItem: async () => {
        disk = null;
      },
    };
    const app = createChatStore(asynchronous);
    await app.persist.rehydrate();
    const id = app.getState().createSession("vida");
    exchange(app, id, "hola", "buenas");
    app.getState().appendUserMessage(id, "otra");
    await Promise.resolve();
    expect(savedState()).toEqual({ sessions: expect.anything(), messages: expect.anything() });

    const again = createChatStore(asynchronous);
    await again.persist.rehydrate();
    // Un solo escritor: nadie más puede estar siguiendo ese turno.
    expect(thread(again, id)).toEqual(["hola [done]", "buenas [done]", "otra [error]"]);
    again.getState().deleteSession(id);
    await Promise.resolve();
    expect(savedState()).toEqual({ sessions: {}, messages: {} });
    expect(again.persist.getOptions().name).toBe(KEY);
  });
});
