import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StateStorage } from "zustand/middleware";
import { createBackendSessionStore } from "./backendSessions";
import { type ChatAccount, TURN_BEAT_MS, TURN_GRACE_MS } from "./persistence";
import { createChatStore } from "./store";

/**
 * El historial con más de un escritor: dos stores de verdad sobre el mismo almacenamiento.
 * El aviso de que la otra escribió (`storage`) llega cuando el test quiere (`sync`), así se
 * prueba también lo que pasa si una escribe antes de enterarse.
 */

const KEY = "ynara.chat";
let disk: string | null = null;
/** Cuota llena: `setItem` no escribe y no avisa, como el de la web. */
let full = false;
/** La clave de la versión anterior, cuando se usa la nueva (con cuenta). */
let oldKey: string | null = null;
let hasAccount = false;
const isOld = (name: string) => hasAccount && name === KEY;
const shared: StateStorage = {
  getItem: (name) => (isOld(name) ? oldKey : disk),
  setItem: (name, value) => {
    if (full) return;
    if (isOld(name)) oldKey = value;
    else disk = value;
  },
  removeItem: (name) => {
    if (isOld(name)) oldKey = null;
    else disk = null;
  },
};
type Tab = ReturnType<typeof createChatStore>;
const openTab = (account?: ChatAccount) => {
  hasAccount = account !== undefined;
  return createChatStore(shared, account);
};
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
  oldKey = null;
  full = false;
  hasAccount = false;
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

  /** Pasan `ms` con la pestaña del turno viva: avisa cada tanto, como en la web. */
  function beating(tab: Tab, id: string, answer: string, ms: number) {
    for (let t = 0; t < ms; t += TURN_BEAT_MS) {
      vi.advanceTimersByTime(TURN_BEAT_MS);
      tab.getState().keepStreamAlive(id, answer);
    }
  }

  it("un turno de 9 minutos no se da por muerto mientras su pestaña lo sigue", () => {
    const { a, id, turn } = midTurn();
    turn.accept("b-9");
    const b = openTab();
    beating(a, id, turn.answer, 9 * 60 * 1000);
    sync(b);
    expect(thread(b, id)).toEqual(["hola [done]", " [streaming]"]);
    // Sin más avisos, sí: pasado el plazo desde el último.
    vi.advanceTimersByTime(TURN_GRACE_MS);
    sync(b);
    expect(thread(b, id)).toEqual(["hola [error]"]);
    turn.token("listo");
    turn.finish();
    expect(savedState().messages[id][1]).not.toHaveProperty("aliveAt");
  });

  it("si el reintento de otra pestaña no se acepta, la respuesta que sí llega queda", () => {
    const { a, id, turn } = midTurn();
    turn.accept("b-9");
    vi.advanceTimersByTime(TURN_GRACE_MS);
    const b = openTab();
    b.getState().setMessageStatus(id, turn.question, "sending");
    const retry = b.getState().startAssistantStream(id, turn.question);
    b.getState().failAssistantStream(id, retry, "other_tab", { retryAfterSeconds: 30 });
    sync(a);
    turn.token("tardó pero llegó");
    turn.finish();
    sync(b);
    for (const tab of [a, b, openTab()]) {
      expect(thread(tab, id)).toEqual(["hola [done]", "tardó pero llegó [done]"]);
      expect(tab.getState().messages[id]?.[0]).not.toHaveProperty("retryAt");
      expect(tab.getState().messages[id]?.[0]).not.toHaveProperty("replaceOnResend");
    }
  });

  it("si la respuesta llega con el reintento en camino, el rechazo no la da por fallida", () => {
    const { id, turn } = midTurn();
    turn.accept("b-9");
    vi.advanceTimersByTime(TURN_GRACE_MS);
    const b = openTab();
    b.getState().setMessageStatus(id, turn.question, "sending");
    const retry = b.getState().startAssistantStream(id, turn.question);
    turn.token("llegó");
    turn.finish();
    sync(b);
    b.getState().failAssistantStream(id, retry, "rate_limited");
    expect(thread(b, id)).toEqual(["hola [done]", "llegó [done]"]);
    expect(savedThread(id)).toEqual(["hola [done]", "llegó [done]"]);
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

describe("con la cuota llena", () => {
  it("lo que no se pudo guardar no se pierde al releer, y se guarda cuando hay lugar", () => {
    const a = openTab();
    const id = a.getState().createSession("vida");
    exchange(a, id, "primera", "respuesta");
    const old = a.getState().createSession("vida");
    const b = openTab();
    full = true;
    exchange(a, id, "segunda", "sin lugar");
    a.getState().renameSession(id, "Viaje");
    a.getState().deleteSession(old);
    sync(a);
    const all = ["primera [done]", "respuesta [done]", "segunda [done]", "sin lugar [done]"];
    expect(thread(a, id)).toEqual(all);
    expect(a.getState().sessions[id]?.title).toBe("Viaje");
    expect(a.getState().sessions[old]).toBeUndefined();

    full = false;
    b.getState().createSession("estudio");
    sync(a);
    a.getState().createSession("vida");
    sync(b);
    for (const tab of [a, b]) {
      expect(thread(tab, id)).toEqual(all);
      expect(tab.getState().sessions[old]).toBeUndefined();
    }
  });
});

describe("lo guardado con otra forma", () => {
  const meta = { id: "s", mode: "vida", createdAt: 1, updatedAt: 1 };
  const good = { id: "q", role: "user", text: "sirve", status: "done" };
  it.each([
    ["sin nada adentro", { state: {} }, []],
    ["sin estado", {}, []],
    ["un valor suelto", 3, []],
    ["sin mensajes", { state: { sessions: { s: meta } } }, []],
    ["una lista que no es", { state: { sessions: { s: meta }, messages: { s: "x" } } }, []],
    [
      "nulos y mensajes a medias",
      {
        state: {
          sessions: { s: meta, roto: null, raro: { ...meta, mode: "otro" } },
          messages: {
            s: [
              null,
              good,
              { id: "m" },
              { ...good, id: "x", status: "?" },
              { ...good, actions: 1 },
            ],
            roto: [good],
          },
          gone: { a: "ayer", b: 1 },
        },
        version: 0,
      },
      ["sirve [done]"],
    ],
  ])("%s: queda lo que sirve y se puede seguir", (_, saved, kept) => {
    disk = JSON.stringify(saved);
    const tab = openTab();
    expect(Object.keys(tab.getState().sessions)).toEqual(
      "s" in tab.getState().sessions ? ["s"] : [],
    );
    expect(thread(tab, "s")).toEqual(kept);
    // También si se rompe con la app abierta: la próxima escritura lo une.
    disk = JSON.stringify(saved);
    const id = kept.length > 0 ? "s" : tab.getState().createSession("vida");
    exchange(tab, id, "hola", "buenas");
    const all = [...kept, "hola [done]", "buenas [done]"];
    expect(thread(tab, id)).toEqual(all);
    expect(thread(openTab(), id)).toEqual(all);
  });

  it("un modo o un estado que esta versión no conoce no se ve, y sigue en lo guardado", () => {
    const fresh = [
      { id: "f1", role: "user", text: "nueva", status: "done" },
      { id: "f2", role: "assistant", text: "", status: "waiting" },
    ];
    const pending = { id: "x", role: "assistant", text: "a medias", status: "waiting", extra: 1 };
    const state = {
      sessions: { s: meta, f: { ...meta, id: "f", mode: "finanzas" } },
      messages: { s: [good, pending, { ...good, id: "q2", text: "otra" }], f: fresh },
    };
    disk = JSON.stringify({ state, version: 0 });
    const tab = openTab();
    expect(Object.keys(tab.getState().sessions)).toEqual(["s"]);
    exchange(tab, "s", "hola", "buenas");
    expect(thread(tab, "s")).toEqual([
      "sirve [done]",
      "otra [done]",
      "hola [done]",
      "buenas [done]",
    ]);
    expect(savedState().sessions.f).toEqual(state.sessions.f);
    expect(savedState().messages.f).toEqual(fresh);
    expect(savedState().messages.s.slice(0, 3)).toEqual(state.messages.s);
    expect(savedState()).not.toHaveProperty("unread");

    // Lo que se descarta acá se va entero, y vaciar vacía todo.
    tab.getState().rewindToUserMessage("s", "q", "editada");
    expect(savedThread("s")).toEqual(["editada [sending]"]);
    tab.getState().reset();
    expect(savedState().sessions).toEqual({});
    expect(savedState().messages).toEqual({});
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

  const oldChats = (...texts: string[]) => ({
    sessions: Object.fromEntries(
      texts.map((_, i) => [
        `s${i || ""}`,
        { id: `s${i || ""}`, mode: "vida", createdAt: 1, updatedAt: 1 },
      ]),
    ),
    messages: Object.fromEntries(
      texts.map((text, i) => [
        `s${i || ""}`,
        [{ id: `q${i || ""}`, role: "user", text, status: "done" }],
      ]),
    ),
  });
  const unowned = () => JSON.stringify({ state: oldChats("de antes"), version: 0 });
  /** Lo guardado en la clave nueva, sin el dueño. */
  const dropOwner = () => {
    const { owner: _owner, ...state } = savedState();
    disk = JSON.stringify({ state, version: 0 });
  };

  it("lo que aparece sin dueño en la clave nueva es de otro: ni se lee ni se queda", () => {
    disk = unowned();
    const { tab } = tabOf("ana");
    expect(tab.getState().sessions).toEqual({});
    tab.getState().createSession("vida");
    expect(savedState().owner).toBe("ana");
    expect(disk).not.toContain("de antes");
  });

  it("lo mudado ya es de quien abrió, aunque salga desde otra pestaña sin escribir nada", () => {
    oldKey = unowned();
    tabOf("ana");
    expect(savedState().owner).toBe("ana");
    // La pestaña vieja cierra la sesión y no conoce la clave nueva; entra otra persona.
    oldKey = null;
    onDisk = "beto";
    const { tab } = tabOf("beto");
    expect(tab.getState().sessions).toEqual({});
    tab.getState().createSession("vida");
    expect(disk).not.toContain("de antes");
  });

  it("sin sesión abierta no se sabe de quién es: se borra y no aparece al entrar", () => {
    oldKey = unowned();
    onDisk = null;
    const { tab, me } = tabOf(null);
    expect(tab.getState().sessions).toEqual({});
    expect([oldKey, disk]).toEqual([null, null]);
    onDisk = "beto";
    me.user = "beto";
    sync(tab);
    expect(tab.getState().sessions).toEqual({});
  });

  describe("con charlas en las dos claves", () => {
    beforeEach(() => {
      oldKey = unowned();
      const { tab } = tabOf("ana");
      exchange(tab, "s", "ya mudada", "respuesta");
      // Lo que la versión anterior siguió escribiendo con la charla en memoria.
      const old = oldChats("de antes", "otra charla");
      old.messages.s?.push({ id: "tarde", role: "user", text: "lo de después", status: "done" });
      oldKey = JSON.stringify({ state: old, version: 0 });
    });

    it("de la misma cuenta y con una charla en común, se unen", () => {
      const { tab } = tabOf("ana");
      expect(oldKey).toBeNull();
      expect([...thread(tab, "s")].sort()).toEqual(
        ["de antes", "lo de después", "respuesta", "ya mudada"].map((text) => `${text} [done]`),
      );
      expect(thread(tab, "s1")).toEqual(["otra charla [done]"]);
      expect(thread(tabOf("ana").tab, "s1")).toEqual(["otra charla [done]"]);
    });

    it("de la misma cuenta pero sin ninguna en común, las pudo dejar otra persona", () => {
      const { s: _s, ...sessions } = oldChats("de antes", "de quién").sessions;
      const messages = { s1: oldChats("de antes", "de quién").messages.s1 };
      oldKey = JSON.stringify({ state: { sessions, messages }, version: 0 });
      const { tab } = tabOf("ana");
      expect(Object.keys(tab.getState().sessions)).toEqual(["s"]);
      expect(oldKey).toBeNull();
      expect(disk).not.toContain("de quién");
    });

    it.each([
      ["son de otra cuenta", () => (onDisk = "beto")],
      ["no se sabe de quién son", dropOwner],
    ])("si las de la clave nueva %s, no se une nada", (_, change) => {
      change();
      const { tab } = tabOf(onDisk);
      expect(tab.getState().sessions).toEqual({});
      expect(oldKey).toBeNull();
    });
  });

  it("lo de la versión anterior se muda una vez, y lo que escriba después no se mezcla", () => {
    oldKey = unowned();
    const { tab } = tabOf("ana");
    expect(thread(tab, "s")).toEqual(["de antes [done]"]);
    expect(oldKey).toBeNull();
    // Guardado aunque nadie escriba todavía.
    expect(savedThread("s")).toEqual(["de antes [done]"]);
    tab.getState().deleteSession("s");

    // Una pestaña con la versión anterior escribe lo que tenía en memoria.
    oldKey = unowned();
    sync(tab);
    expect(tab.getState().sessions).toEqual({});
    const { tab: next } = tabOf("ana");
    expect(next.getState().sessions).toEqual({});
    expect(oldKey).toBeNull();
  });

  it("si no entra en la clave nueva, sigue en la de antes", () => {
    oldKey = unowned();
    full = true;
    const put = shared.setItem;
    shared.setItem = (name, value) => {
      if (isOld(name)) oldKey = value;
    };
    const { tab } = tabOf("ana");
    shared.setItem = put;
    expect(thread(tab, "s")).toEqual(["de antes [done]"]);
    expect(oldKey).toBe(unowned());
    expect(disk).toBeNull();
    full = false;
    expect(thread(tabOf("ana").tab, "s")).toEqual(["de antes [done]"]);
    expect(oldKey).toBeNull();
  });

  it("al cerrar la sesión no queda nada en ninguna de las dos claves", () => {
    const { tab } = tabOf("ana");
    tab.getState().createSession("vida");
    oldKey = unowned();
    tab.getState().reset();
    expect(oldKey).toBeNull();
    expect(savedState().sessions).toEqual({});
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

describe("la sesión del backend de cada charla", () => {
  it("cada pestaña anota las suyas sin pisar las de la otra, y olvidar es de las dos", () => {
    const a = createBackendSessionStore(shared);
    const b = createBackendSessionStore(shared);
    const saved = () => savedState().byLocalId;
    a.getState().setBackendSessionId("uno", "b-1");
    b.getState().setBackendSessionId("dos", "b-2");
    a.getState().setBackendSessionId("tres", "b-3");
    expect(saved()).toEqual({ uno: "b-1", dos: "b-2", tres: "b-3" });
    void a.persist.rehydrate();
    expect(a.getState().getBackendSessionId("dos")).toBe("b-2");
    a.getState().forgetBackendSessionId("dos");
    b.getState().setBackendSessionId("uno", "b-9");
    expect(saved()).toEqual({ uno: "b-9", tres: "b-3" });
    // Vaciarlo se lleva también la que esta pestaña no vio.
    b.getState().setBackendSessionId("cuatro", "b-4");
    a.getState().reset();
    expect(saved()).toEqual({});
  });

  it("una pestaña que no se enteró del cambio de cuenta no toca las de la nueva", () => {
    let onDisk = "ana";
    const storeOf = (user: string) => {
      const me = { user };
      return {
        me,
        store: createBackendSessionStore(shared, {
          current: () => me.user,
          saved: () => onDisk,
        }),
      };
    };
    const late = storeOf("ana");
    late.store.getState().setBackendSessionId("uno", "b-ana");
    onDisk = "beto";
    const { store } = storeOf("beto");
    expect(store.getState().byLocalId).toEqual({});
    store.getState().setBackendSessionId("dos", "b-beto");
    late.store.getState().setBackendSessionId("tres", "b-ana-2");
    late.store.getState().reset();
    expect(savedState()).toEqual({ byLocalId: { dos: "b-beto" }, owner: "beto" });
    // Al enterarse, suelta las suyas y toma las que hay.
    late.store.getState().setBackendSessionId("cuatro", "b-ana-3");
    late.me.user = "beto";
    void late.store.persist.rehydrate();
    expect(late.store.getState().byLocalId).toEqual({ dos: "b-beto" });
  });

  it("con la cuota llena, lo anotado no se pierde al releer", () => {
    const a = createBackendSessionStore(shared);
    a.getState().setBackendSessionId("uno", "b-1");
    full = true;
    a.getState().setBackendSessionId("dos", "b-2");
    void a.persist.rehydrate();
    expect(a.getState().byLocalId).toEqual({ uno: "b-1", dos: "b-2" });
  });
});
