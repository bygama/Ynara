import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UseVoice, VoiceLevel, VoiceState } from "@/features/chat/useVoice";
import { useA11yStore } from "@/stores/a11y";

let mockPathname = "/hoy";
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push, replace: vi.fn() }),
}));
let handsFree = false;
vi.mock("@ynara/core/features/profile", () => ({
  useMe: () => ({ data: { preferences: { hands_free: handsFree } } }),
}));
const toast = vi.fn();
vi.mock("@/components/kit/ToastStack", () => ({ useToast: () => toast }));
// El stream real va contra la red: acá solo importa que exista.
vi.mock("@/features/chat/useChatStream", () => ({
  useChatStream: () => ({ send: vi.fn(), cancel: vi.fn(), isStreaming: false }),
}));

// La máquina de la voz se controla desde el test (su propio test la cubre entera).
let voiceState: VoiceState = { kind: "idle" };
let supported = true;
// El navegador puede grabar (`isVoiceSupported`); `supported` suma el backend.
let browserOk = true;
const press = vi.fn();
const cancel = vi.fn();
const dismiss = vi.fn();
let onTranscript: ((text: string) => Promise<string | null>) | null = null;
// El nivel que "mide" la voz (`null`: sin con qué medir) y si la pantalla lo pidió.
let measured: number | null = null;
let meterAsked: boolean | undefined;
vi.mock("@/features/chat/useVoice", () => ({
  isVoiceSupported: () => browserOk,
  useVoice: (opts: {
    onTranscript: (text: string) => Promise<string | null>;
    meter?: boolean;
  }): UseVoice & { level: VoiceLevel } => {
    onTranscript = opts.onTranscript;
    meterAsked = opts.meter;
    return {
      level: () => measured,
      state: voiceState,
      supported,
      press,
      cancel,
      dismiss,
      speakReply: vi.fn(),
      unlock: vi.fn(),
    };
  },
}));

const { useChatStore } = await import("@/features/chat/store");
const { startTurn } = await import("@/features/chat/liveTurns");
const {
  ANSWERING_TOAST,
  SAVED_TOAST,
  VoiceScreen,
  VOICE_HINT,
  VOICE_OFF_TEXT,
  VOICE_STATE_TEXT,
  diamondStateOf,
  voiceOffCopy,
} = await import("./VoiceScreen");

function screenAt(active: boolean) {
  return (
    <VoiceScreen
      active={active}
      onClose={() => {}}
      onReady={() => {}}
      onListeningChange={() => {}}
    />
  );
}

/** La charla que abrió la voz (fuera de `/chat/[id]`). */
function openedSession(): string {
  const [id] = Object.keys(useChatStore.getState().sessions);
  if (!id) throw new Error("la voz no abrió ninguna charla");
  return id;
}

function renderScreen(active = true) {
  const onClose = vi.fn();
  const utils = render(
    <VoiceScreen
      active={active}
      onClose={onClose}
      onReady={() => {}}
      onListeningChange={() => {}}
    />,
  );
  return { onClose, ...utils };
}

beforeEach(() => {
  mockPathname = "/hoy";
  voiceState = { kind: "idle" };
  supported = true;
  browserOk = true;
  handsFree = false;
  onTranscript = null;
  measured = null;
  meterAsked = undefined;
  useA11yStore.setState({ motion: "auto" });
  toast.mockReset();
  push.mockReset();
  press.mockReset();
  cancel.mockReset();
  dismiss.mockReset();
  useChatStore.getState().reset();
});

describe("VoiceScreen", () => {
  it("al entrar escucha (una sola vez) y dice el estado", () => {
    renderScreen();
    expect(press).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent(VOICE_STATE_TEXT.idle);
    expect(screen.getByText(VOICE_HINT.start)).toBeInTheDocument();
  });

  it("la pista va solo en reposo: escuchando o hablando no se repite lo que dice el estado", () => {
    voiceState = { kind: "recording" };
    const { rerender } = renderScreen();
    expect(screen.queryByText(VOICE_HINT.start)).toBeNull();
    voiceState = { kind: "speaking" };
    rerender(screenAt(true));
    expect(screen.queryByText(VOICE_HINT.start)).toBeNull();
    for (const text of [
      ...Object.values(VOICE_STATE_TEXT),
      ...Object.values(VOICE_OFF_TEXT),
      ...Object.values(VOICE_HINT),
    ]) {
      expect(text).not.toMatch(/diamante/);
    }
  });

  it("cada estado mueve el diamante y cambia lo que hace tocarlo", () => {
    voiceState = { kind: "recording" };
    const { rerender } = renderScreen();
    expect(screen.getByRole("button", { name: "Terminar y mandar" })).toBeInTheDocument();
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "listening");

    // Pensando manda la marea, que gira: el diamante queda quieto (§6.2).
    for (const kind of ["transcribing", "waiting"] as const) {
      voiceState = { kind };
      rerender(screenAt(true));
      expect(document.querySelector(".y-voz-stage")).toHaveAttribute("data-state", "thinking");
      expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "rest");
    }

    voiceState = { kind: "speaking" };
    rerender(
      <VoiceScreen active onClose={() => {}} onReady={() => {}} onListeningChange={() => {}} />,
    );
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "speaking");
    fireEvent.click(screen.getByRole("button", { name: "Interrumpir" }));
    expect(press).toHaveBeenCalled();
  });

  it("el escenario dice qué hace la esfera en cada estado de la voz", () => {
    const stage = () => document.querySelector(".y-voz-stage")?.getAttribute("data-state");
    const { rerender } = renderScreen();
    expect(stage()).toBe("idle");
    const cases: [VoiceState, string][] = [
      [{ kind: "requesting" }, "idle"],
      [{ kind: "recording" }, "listening"],
      [{ kind: "transcribing" }, "thinking"],
      [{ kind: "waiting" }, "thinking"],
      [{ kind: "speaking" }, "speaking"],
      [{ kind: "denied" }, "off"],
      [{ kind: "error", message: "No pude abrir el micrófono." }, "off"],
    ];
    for (const [state, expected] of cases) {
      voiceState = state;
      rerender(screenAt(true));
      expect(stage()).toBe(expected);
    }
    // Apagada, el diamante queda quieto: no respira.
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "rest");
  });

  it("el diamante, por estado de la esfera: quieto al pensar y apagada", () => {
    expect(diamondStateOf("idle")).toBe("idle");
    expect(diamondStateOf("listening")).toBe("listening");
    expect(diamondStateOf("thinking")).toBe("rest");
    expect(diamondStateOf("speaking")).toBe("speaking");
    expect(diamondStateOf("off")).toBe("rest");
  });

  it("sin grabación en el navegador, la esfera queda apagada", () => {
    supported = false;
    renderScreen();
    expect(document.querySelector(".y-voz-stage")).toHaveAttribute("data-state", "off");
    expect(document.querySelector(".y-diamond")).toHaveAttribute("data-state", "rest");
  });

  it("la esfera es el relleno de marca con la marea adentro, sobre un fondo liso", () => {
    renderScreen();
    const orb = screen.getByRole("button", { name: "Hablar" });
    const sphere = orb.querySelector(".y-voz-sphere");
    expect(sphere).toHaveClass("y-brand-fill");
    expect(sphere?.querySelector(".y-waves.is-luz.y-voz-tide")).not.toBeNull();
    expect(orb.querySelectorAll(".y-voz-ring")).toHaveLength(1);
    // El viaje desde la muesca se mide sobre este diamante (`VoiceHost`).
    expect(orb.querySelector(":scope > .y-diamond .y-diamond-core")).not.toBeNull();
    // El fondo ya no es superficie de marca ni lleva textura: la marca es la esfera.
    expect(document.querySelectorAll(".y-brand-fill")).toHaveLength(1);
    expect(document.querySelector(".y-voz-bg")?.childElementCount).toBe(0);
    expect(document.querySelectorAll(".y-waves")).toHaveLength(1);
  });

  it("pide medir la voz: el nivel sale de la toma y de la respuesta", () => {
    renderScreen();
    expect(meterAsked).toBe(true);
  });

  it("sin grabación en el navegador, dice eso y ofrece escribir en el chat", () => {
    supported = false;
    browserOk = false;
    const { onClose } = renderScreen();
    expect(press).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(VOICE_OFF_TEXT.unsupported);
    expect(screen.queryByText(VOICE_STATE_TEXT.idle)).toBeNull();
    // La única salida es el botón: la pista no la repite.
    expect(document.querySelector(".y-voz-hint")).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole("button", { name: "Escribir en el chat" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledWith("/chat");
  });

  it("un error de la voz se dice tal cual, una vez, con su salida abajo", () => {
    voiceState = { kind: "error", message: "No encontré un micrófono." };
    renderScreen();
    expect(screen.getByRole("status")).toHaveTextContent("No encontré un micrófono.");
    expect(screen.getAllByText("No encontré un micrófono.")).toHaveLength(1);
    expect(screen.getByText(VOICE_HINT.noMic)).toBeInTheDocument();
    expect(screen.queryByText(VOICE_STATE_TEXT.error)).toBeNull();
  });

  it("sin permiso: qué pasa arriba y la salida abajo", () => {
    voiceState = { kind: "denied" };
    renderScreen();
    expect(screen.getByRole("status")).toHaveTextContent("Necesito permiso para el micrófono.");
    expect(screen.getByText("Podés habilitarlo en el navegador.")).toBeInTheDocument();
  });

  it("apagada, el estado y la pista nunca dicen lo mismo ni repiten el botón", () => {
    const cases: [VoiceState, boolean, boolean][] = [
      [{ kind: "idle" }, false, false],
      [{ kind: "idle" }, false, true],
      [{ kind: "denied" }, true, true],
      [{ kind: "error", message: "No pude abrir el micrófono." }, true, true],
      [{ kind: "error", message: "No encontré un micrófono." }, true, true],
      [{ kind: "error", message: "No pude reproducir la respuesta." }, true, true],
      [{ kind: "error", message: "No pude usar la voz. Probá de nuevo o escribime." }, true, true],
      [{ kind: "error", message: "No te escuché. Probá de nuevo." }, true, true],
      [{ kind: "error", message: "La voz no está disponible." }, false, true],
      [{ kind: "error", message: "Ese formato de audio no está soportado." }, true, true],
      [
        { kind: "error", message: "El texto es demasiado largo para leerlo en voz alta." },
        true,
        true,
      ],
      [
        {
          kind: "error",
          message:
            "Llegaste al límite de voz de hoy. Mañana vas a poder usarla de nuevo; mientras, podés seguir escribiendo.",
        },
        true,
        true,
      ],
      [{ kind: "error", message: "" }, true, true],
    ];
    for (const [state, ok, browser] of cases) {
      const copy = voiceOffCopy(state, ok, browser);
      expect(copy).not.toBeNull();
      if (!copy) continue;
      expect(copy.state).not.toBe("");
      expect(copy.hint).not.toBe(copy.state);
      if (copy.hint) expect(copy.state).not.toContain(copy.hint);
      // «Escribir en el chat» ya es un botón, justo arriba de la pista.
      expect(copy.hint).not.toMatch(/escrib/i);
    }
    // Un error que ya trae su salida no suma pista; uno que no, la suma.
    expect(
      voiceOffCopy({ kind: "error", message: "No te escuché. Probá de nuevo." }, true, true)?.hint,
    ).toBe("");
    expect(
      voiceOffCopy({ kind: "error", message: "No pude abrir el micrófono." }, true, true)?.hint,
    ).toBe(VOICE_HINT.retry);
    // Una lectura que no se puede hacer no se arregla grabando otra toma.
    expect(
      voiceOffCopy(
        { kind: "error", message: "El texto es demasiado largo para leerlo en voz alta." },
        true,
        true,
      )?.hint,
    ).toBe(VOICE_HINT.playback);
    // Con la transcripción apagada en el backend, probar de nuevo no sirve: queda el botón.
    expect(
      voiceOffCopy({ kind: "error", message: "La voz no está disponible." }, false, true)?.hint,
    ).toBe("");
    expect(voiceOffCopy({ kind: "recording" }, true, true)).toBeNull();
    // La cuota del día: el estado dice qué pasa y la pista cuándo vuelve, sin
    // repetir «podés seguir escribiendo» arriba del botón.
    const quota = voiceOffCopy(
      {
        kind: "error",
        code: "voice_quota_exceeded",
        message:
          "Llegaste al límite de voz de hoy. Mañana vas a poder usarla de nuevo; mientras, podés seguir escribiendo.",
      },
      true,
      true,
    );
    expect(quota).toEqual({
      state: "Llegaste al límite de voz de hoy.",
      hint: "Mañana vas a poder usarla de nuevo.",
    });
  });

  it("fuera de una charla abre una nueva y, si quedó vacía, la borra al salir", () => {
    const { unmount } = renderScreen();
    expect(Object.keys(useChatStore.getState().sessions)).toHaveLength(1);
    unmount();
    expect(Object.keys(useChatStore.getState().sessions)).toHaveLength(0);
  });

  it("en /chat/[id] habla en esa charla y no abre otra", () => {
    const id = useChatStore.getState().createSession("vida");
    mockPathname = `/chat/${id}`;
    const { unmount } = renderScreen();
    expect(Object.keys(useChatStore.getState().sessions)).toEqual([id]);
    unmount();
    expect(useChatStore.getState().sessions[id]).toBeDefined();
  });

  it("al salir corta la toma y la lectura", () => {
    const { rerender } = renderScreen();
    act(() => {
      rerender(
        <VoiceScreen
          active={false}
          onClose={() => {}}
          onReady={() => {}}
          onListeningChange={() => {}}
        />,
      );
    });
    expect(cancel).toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalled();
  });

  it("una charla de voz con algo adentro no se borra y avisa con «Ver»", () => {
    const { unmount } = renderScreen();
    const id = openedSession();
    const chat = useChatStore.getState();
    const question = chat.appendUserMessage(id, "¿Qué tengo hoy?");
    const answer = chat.startAssistantStream(id, question);
    chat.appendStreamDelta(id, answer, "Nada agendado.");
    chat.finishAssistantStream(id, answer, { finishReason: "stop" });
    unmount();
    expect(useChatStore.getState().sessions[id]).toBeDefined();
    expect(toast).toHaveBeenCalledWith(SAVED_TOAST, expect.anything());
    const [, options] = toast.mock.calls[0] as [
      string,
      { action: { label: string; run: () => void } },
    ];
    expect(options.action.label).toBe("Ver");
    options.action.run();
    expect(push).toHaveBeenCalledWith(`/chat/${id}`);
  });

  it("si se cerró con la respuesta en camino, el turno sigue y el aviso lo dice", async () => {
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal;
        return new Promise(() => {});
      }),
    );
    const { unmount } = renderScreen();
    const id = openedSession();
    const question = useChatStore.getState().appendUserMessage(id, "¿Qué tengo hoy?");
    void startTurn(id, { text: "¿Qué tengo hoy?", mode: "vida", session_id: null }, question);
    unmount();
    expect(toast).toHaveBeenCalledWith(ANSWERING_TOAST, expect.anything());
    expect(signal?.aborted).toBe(false);
    vi.unstubAllGlobals();
  });

  it("al salir por «Escribir en el chat» no hace falta el aviso", () => {
    const { unmount } = renderScreen();
    const id = openedSession();
    useChatStore.getState().appendUserMessage(id, "Hola");
    fireEvent.click(screen.getByRole("button", { name: "Escribir en el chat" }));
    expect(push).toHaveBeenCalledWith(`/chat/${id}`);
    unmount();
    expect(toast).not.toHaveBeenCalled();
  });

  it("una transcripción que llega con la pantalla ya cerrándose se descarta", async () => {
    const { rerender } = renderScreen();
    const id = openedSession();
    act(() => rerender(screenAt(false)));
    await expect(onTranscript?.("Hola Ynara")).resolves.toBeNull();
    expect(useChatStore.getState().messages[id] ?? []).toHaveLength(0);
  });

  it("con manos libres vuelve a escuchar al terminar de hablar, pero no si se la cortó", () => {
    vi.useFakeTimers();
    try {
      handsFree = true;
      voiceState = { kind: "speaking" };
      const { rerender } = renderScreen();
      press.mockReset();
      // Fin natural: vuelve a escuchar sola.
      voiceState = { kind: "idle" };
      rerender(screenAt(true));
      act(() => vi.advanceTimersByTime(400));
      expect(press).toHaveBeenCalledOnce();

      // Cortada: tocar el diamante la calla y no pide otra toma.
      voiceState = { kind: "speaking" };
      rerender(screenAt(true));
      press.mockReset();
      fireEvent.click(screen.getByRole("button", { name: "Interrumpir" }));
      voiceState = { kind: "idle" };
      rerender(screenAt(true));
      act(() => vi.advanceTimersByTime(400));
      expect(press).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("el nivel en vivo", () => {
    /** Los cuadros pendientes, para correrlos a mano con un reloj propio. */
    let frames: FrameRequestCallback[] = [];
    const frame = (t: number) => {
      const pending = frames;
      frames = [];
      for (const callback of pending) callback(t);
    };
    const stage = () => document.querySelector<HTMLElement>(".y-voz-stage");
    const level = () => Number(stage()?.style.getPropertyValue("--level"));
    const turn = () => Number(stage()?.style.getPropertyValue("--turn") || "0");
    /** El nivel del diamante: `null` si no tiene (`data-live` ausente). */
    const diamondLevel = () => {
      const dia = document.querySelector<HTMLElement>(".y-diamond");
      return dia?.hasAttribute("data-live") ? dia.style.getPropertyValue("--level") : null;
    };

    beforeEach(() => {
      frames = [];
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
        frames.push(callback),
      );
      vi.stubGlobal("cancelAnimationFrame", () => {
        frames = [];
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("al escuchar, el nivel es el de la voz de la persona: sube rápido y baja lento", () => {
      voiceState = { kind: "recording" };
      measured = 1;
      renderScreen();
      expect(stage()).toHaveAttribute("data-live");
      frame(1000);
      frame(1016);
      frame(1032);
      const up = level();
      expect(up).toBeGreaterThan(0.4);
      expect(up).toBeLessThanOrEqual(1);
      // El diamante no: manda el aura (DESIGN.md §6.2). Queda en 0, sin anillos que crecen.
      expect(diamondLevel()).toBe("0.000");
      // Se calló: baja de a poco, no de golpe.
      measured = 0;
      frame(1048);
      expect(level()).toBeGreaterThan(up * 0.8);
      expect(level()).toBeLessThan(up);
      // Escuchando, la marea no gira.
      expect(turn()).toBe(0);
    });

    it("al hablar, sigue el audio de la respuesta y la marea gira con él", () => {
      voiceState = { kind: "speaking" };
      measured = 0;
      renderScreen();
      frame(1000);
      frame(1016);
      // El audio todavía no suena: la esfera no late por su cuenta.
      expect(level()).toBe(0);
      const quiet = turn();
      measured = 0.8;
      frame(1032);
      frame(1048);
      expect(level()).toBeGreaterThan(0.3);
      expect(turn()).toBeGreaterThan(quiet);
      // Manda la esfera: el núcleo del diamante no late con la voz.
      expect(diamondLevel()).toBe("0.000");
    });

    it("sin con qué medir, queda el pulso de respaldo (y el diamante no late por su cuenta)", () => {
      voiceState = { kind: "speaking" };
      measured = null;
      renderScreen();
      frame(1000);
      frame(1100);
      expect(level()).toBeGreaterThan(0);
      // Con nivel fijo (data-live) el diamante no cae en su latido de respaldo.
      expect(diamondLevel()).toBe("0.000");
    });

    it("pensando gira la marea, sin nivel; y al volver a reposo todo queda quieto", () => {
      voiceState = { kind: "waiting" };
      const { rerender } = renderScreen();
      frame(1000);
      frame(1100);
      expect(turn()).toBeGreaterThan(0);
      expect(level()).toBe(0);
      expect(stage()).not.toHaveAttribute("data-live");
      const at = turn();

      voiceState = { kind: "idle" };
      rerender(screenAt(true));
      expect(frames).toHaveLength(0);
      // La marea se queda donde estaba: no salta a cero.
      expect(turn()).toBe(at);
    });

    it("con menos movimiento no se anima nada: nivel 0 y el estado lo dice el texto", () => {
      useA11yStore.setState({ motion: "reduce" });
      voiceState = { kind: "speaking" };
      measured = 0.9;
      renderScreen();
      expect(frames).toHaveLength(0);
      expect(level()).toBe(0);
      expect(stage()).not.toHaveAttribute("data-live");
      expect(stage()).toHaveAttribute("data-state", "speaking");
      expect(screen.getByRole("status")).toHaveTextContent(VOICE_STATE_TEXT.speaking);
    });
  });
});
