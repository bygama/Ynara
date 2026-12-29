import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { synthesize, transcribe, VoiceError } from "@/lib/voice";
import { MIN_RECORDING_MS, maxRecordingMs, resetVoiceBackendOff, useVoice } from "./useVoice";

/**
 * Tests de la máquina de estados de la voz. El navegador se falsea en la
 * frontera (micrófono, `MediaRecorder`, `<audio>`, reloj) y el cliente HTTP de
 * la voz se mockea entero: el wire lo cubre `lib/voice.test.ts`.
 */

vi.mock("@/lib/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voice")>()),
  transcribe: vi.fn(),
  synthesize: vi.fn(),
}));

const transcribeMock = vi.mocked(transcribe);
const synthesizeMock = vi.mocked(synthesize);

/** Orden de las llamadas al navegador, para chequear que el destrabe va antes del primer await. */
let calls: string[] = [];

class FakeRecorder {
  static isTypeSupported: (type: string) => boolean = (type) => type === "audio/mp4";
  static last: FakeRecorder | null = null;
  static startThrows = false;
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  startArgs: unknown[] = [];
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? "audio/webm";
    FakeRecorder.last = this;
  }
  start(...args: unknown[]) {
    if (FakeRecorder.startThrows) throw new DOMException("no", "NotSupportedError");
    this.startArgs = args;
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

class FakeAudio {
  static last: FakeAudio | null = null;
  static playRejectsOnce: DOMException | null = null;
  src = "";
  currentTime = 0;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(() => {
    calls.push("play");
    const reject = FakeAudio.playRejectsOnce;
    FakeAudio.playRejectsOnce = null;
    return reject ? Promise.reject(reject) : Promise.resolve();
  });
  pause = vi.fn();
  constructor() {
    FakeAudio.last = this;
  }
}

const track = { stop: vi.fn() };
const getUserMedia = vi.fn();
let now = 0;

beforeEach(() => {
  resetVoiceBackendOff();
  FakeRecorder.isTypeSupported = (type: string) => type === "audio/mp4";
  calls = [];
  now = 0;
  FakeRecorder.last = null;
  FakeRecorder.startThrows = false;
  FakeAudio.last = null;
  FakeAudio.playRejectsOnce = null;
  track.stop = vi.fn();
  getUserMedia.mockImplementation(async () => {
    calls.push("getUserMedia");
    return { getTracks: () => [track] };
  });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("Audio", FakeAudio);
  vi.spyOn(performance, "now").mockImplementation(() => now);
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia },
    configurable: true,
  });
  URL.createObjectURL = vi.fn(() => "blob:voz");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
  Reflect.deleteProperty(navigator, "audioSession");
});

/** Toca el diamante, habla un segundo y lo vuelve a tocar para mandar. */
async function recordOnce(press: () => void) {
  await act(async () => press());
  expect(FakeRecorder.last?.state).toBe("recording");
  now += 1000;
  await act(async () => press());
}

/** Un `synthesize` que no resuelve hasta que lo cortan (el audio "no llegó"). */
function pendingSynthesis() {
  let signal: AbortSignal | undefined;
  synthesizeMock.mockImplementation(
    (_text, s) =>
      new Promise((_resolve, reject) => {
        signal = s;
        s?.addEventListener("abort", () => reject(new DOMException("corte", "AbortError")));
      }),
  );
  return () => signal;
}

describe("useVoice", () => {
  it("hace un turno entero: graba, transcribe, manda y lee la respuesta", async () => {
    transcribeMock.mockResolvedValue("Hola Ynara");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const onTranscript = vi.fn().mockResolvedValue("**Listo**, agendado.");
    const { result } = renderHook(() => useVoice({ onTranscript }));

    expect(result.current.supported).toBe(true);
    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("recording");
    // Safari: se graba en el formato que sabe (mp4) y sin timeslice (un mp4
    // fragmentado puede rebotar en el STT).
    expect(FakeRecorder.last?.mimeType).toBe("audio/mp4");
    expect(FakeRecorder.last?.startArgs).toEqual([]);

    now += 1000;
    await act(async () => result.current.press());
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));

    expect(track.stop).toHaveBeenCalled();
    expect(transcribeMock.mock.calls[0]?.[0].type).toBe("audio/mp4");
    expect(onTranscript).toHaveBeenCalledWith("Hola Ynara");
    // Se lee el texto sin el markdown.
    expect(synthesizeMock.mock.calls[0]?.[0]).toBe("Listo, agendado.");
    const audio = FakeAudio.last;
    expect(audio?.src).toBe("blob:voz");

    act(() => audio?.onended?.());
    expect(result.current.state.kind).toBe("idle");
  });

  it("lee la respuesta a un mensaje escrito", async () => {
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.speakReply("**Listo**, agendado."));
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));

    expect(synthesizeMock.mock.calls[0]?.[0]).toBe("Listo, agendado.");
    act(() => FakeAudio.last?.onended?.());
    expect(result.current.state.kind).toBe("idle");
  });

  it("si el navegador no deja sonar una respuesta escrita, vuelve a idle sin error", async () => {
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    FakeAudio.playRejectsOnce = new DOMException("sin gesto", "NotAllowedError");
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.speakReply("Listo."));

    await waitFor(() => expect(FakeAudio.last?.play).toHaveBeenCalled());
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));
  });

  it("una respuesta que termina con la pantalla cerrada no se lee ni gasta voz", async () => {
    const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn() }));
    const { speakReply } = result.current;
    unmount();
    await act(async () => speakReply("Listo."));
    expect(synthesizeMock).not.toHaveBeenCalled();
  });

  it("escuchar otra vez la misma respuesta no vuelve a pedir el audio", async () => {
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() => useVoice({ onTranscript: async () => null }));
    await act(async () => result.current.speakReply("Listo.", { asked: true }));
    act(() => result.current.dismiss());
    await act(async () => result.current.speakReply("Listo.", { asked: true }));
    expect(result.current.state.kind).toBe("speaking");
    expect(synthesizeMock).toHaveBeenCalledOnce();
    act(() => result.current.dismiss());
    await act(async () => result.current.speakReply("Otra.", { asked: true }));
    expect(synthesizeMock).toHaveBeenCalledTimes(2);
  });

  it("con la lectura apagada en el backend: callado si nadie la pidió; si la pidió, lo dice", async () => {
    synthesizeMock.mockRejectedValue(
      new VoiceError("voice_disabled", "La voz no está disponible.", 503),
    );
    const { result } = renderHook(() => useVoice({ onTranscript: async () => null }));
    await act(async () => result.current.speakReply("Listo."));
    expect(result.current.state.kind).toBe("idle");
    await act(async () => result.current.speakReply("Listo.", { asked: true }));
    expect(result.current.state).toEqual({
      kind: "error",
      message: "La lectura en voz alta no está disponible ahora.",
    });
    expect(synthesizeMock).toHaveBeenCalledOnce();
  });

  it("speakReply no hace nada si la voz está ocupada", async () => {
    pendingSynthesis();
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.speakReply("Primera."));
    await act(async () => result.current.speakReply("Segunda."));

    expect(synthesizeMock).toHaveBeenCalledOnce();
  });

  it("destraba el audio en el gesto, antes de pedir el micrófono", () => {
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    act(() => result.current.press());
    expect(calls).toEqual(["play", "getUserMedia"]);
  });

  it("si el destrabe falla, lo reintenta en el toque que termina la toma", async () => {
    FakeAudio.playRejectsOnce = new DOMException("interrumpido", "AbortError");
    transcribeMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await recordOnce(result.current.press);
    expect(FakeAudio.last?.play).toHaveBeenCalledTimes(2);
  });

  it("sin permiso de micrófono queda en denied, y dismiss lo saca", async () => {
    getUserMedia.mockRejectedValue(new DOMException("no", "NotAllowedError"));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("denied");

    act(() => result.current.dismiss());
    expect(result.current.state.kind).toBe("idle");
  });

  it("sin micrófono conectado muestra un error, no denied", async () => {
    getUserMedia.mockRejectedValue(new DOMException("no", "NotFoundError"));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(result.current.state).toEqual({ kind: "error", message: "No encontré un micrófono." });
  });

  it("un permiso que llega tarde no pisa el pedido siguiente", async () => {
    const audioSession = { type: "auto" };
    Object.defineProperty(navigator, "audioSession", { value: audioSession, configurable: true });
    const oldTrack = { stop: vi.fn() };
    const newTrack = { stop: vi.fn() };
    let grantOld: (stream: unknown) => void = () => {};
    let grantNew: (stream: unknown) => void = () => {};
    getUserMedia
      .mockReturnValueOnce(new Promise((resolve) => (grantOld = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (grantNew = resolve)));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    // Tocar, cancelar y volver a tocar antes de que conteste el primero.
    act(() => result.current.press());
    act(() => result.current.press());
    act(() => result.current.press());
    expect(result.current.state.kind).toBe("requesting");

    await act(async () => grantOld({ getTracks: () => [oldTrack] }));
    expect(oldTrack.stop).toHaveBeenCalled();
    expect(result.current.state.kind).toBe("requesting");
    expect(audioSession.type).toBe("play-and-record");
    expect(FakeRecorder.last).toBeNull();

    await act(async () => grantNew({ getTracks: () => [newTrack] }));
    expect(result.current.state.kind).toBe("recording");
    expect(newTrack.stop).not.toHaveBeenCalled();
    expect(audioSession.type).toBe("play-and-record");
  });

  it("un rechazo que llega tarde no muestra denied en el pedido siguiente", async () => {
    let denyOld: (error: unknown) => void = () => {};
    getUserMedia
      .mockReturnValueOnce(new Promise((_resolve, reject) => (denyOld = reject)))
      .mockReturnValueOnce(new Promise(() => {}));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    act(() => result.current.press());
    act(() => result.current.press());
    act(() => result.current.press());
    await act(async () => denyOld(new DOMException("no", "NotAllowedError")));
    expect(result.current.state.kind).toBe("requesting");
  });

  it("tocar mientras pide permiso cancela, y el micrófono que llega tarde se suelta", async () => {
    let grant: (stream: unknown) => void = () => {};
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    act(() => result.current.press());
    expect(result.current.state.kind).toBe("requesting");
    act(() => result.current.press());
    expect(result.current.state.kind).toBe("idle");

    await act(async () => grant({ getTracks: () => [track] }));
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.state.kind).toBe("idle");
    expect(FakeRecorder.last).toBeNull();
  });

  it("si el grabador no arranca, suelta el micrófono y lo dice", async () => {
    FakeRecorder.startThrows = true;
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(result.current.state).toEqual({
      kind: "error",
      message: "No pude abrir el micrófono.",
    });
    expect(track.stop).toHaveBeenCalled();
  });

  it("un toque de menos de medio segundo no se sube", async () => {
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    now += MIN_RECORDING_MS - 1;
    await act(async () => result.current.press());

    expect(result.current.state.kind).toBe("idle");
    expect(transcribeMock).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });

  it("Escape descarta la toma sin mandarla", async () => {
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    now += 3000;
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(result.current.state.kind).toBe("idle");
    expect(transcribeMock).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });

  it("corta sola la toma al llegar al tope de su formato", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    transcribeMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    now += 59_000;
    act(() => vi.advanceTimersByTime(maxRecordingMs("audio/mp4") - 1));
    expect(result.current.state.kind).toBe("recording");

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.state.kind).toBe("transcribing");
    expect(transcribeMock).toHaveBeenCalledOnce();
  });

  it("el tope es más corto para mp4 (Safari puede ignorar el bitrate)", () => {
    expect(maxRecordingMs("audio/webm;codecs=opus")).toBe(120_000);
    expect(maxRecordingMs("audio/mp4")).toBe(60_000);
    expect(maxRecordingMs("")).toBe(60_000);
  });

  it("en iOS pasa la sesión de audio a playback al soltar el micrófono", async () => {
    const audioSession = { type: "auto" };
    Object.defineProperty(navigator, "audioSession", { value: audioSession, configurable: true });
    transcribeMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(audioSession.type).toBe("play-and-record");
    now += 1000;
    await act(async () => result.current.press());
    expect(audioSession.type).toBe("playback");
  });

  it("una toma en silencio no se manda al chat", async () => {
    transcribeMock.mockResolvedValue("");
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useVoice({ onTranscript }));

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("muestra el mensaje del backend si la transcripción falla", async () => {
    transcribeMock.mockRejectedValue(new VoiceError("voice_timeout", "La voz tardó demasiado."));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await recordOnce(result.current.press);
    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "error",
        message: "La voz tardó demasiado.",
        code: "voice_timeout",
      }),
    );
    expect(result.current.supported).toBe(true);
  });

  it("con la cuota del día agotada, pasa el code del backend junto al mensaje", async () => {
    synthesizeMock.mockRejectedValue(
      new VoiceError("voice_quota_exceeded", "Llegaste al límite de voz de hoy.", 429),
    );
    transcribeMock.mockResolvedValue("Hola");
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "error",
        message: "Llegaste al límite de voz de hoy.",
        code: "voice_quota_exceeded",
      }),
    );
    // La cuota no apaga la voz: mañana vuelve.
    expect(result.current.supported).toBe(true);
  });

  it("el silencio del destrabe no se revoca al desmontar (la URL vive toda la página)", () => {
    const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn() }));
    act(() => result.current.unlock());
    unmount();
    // Revocarla al desmontar la cortaba antes de cargar (StrictMode) y daba ERR_FILE_NOT_FOUND.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it("con la transcripción apagada en el backend, esconde el diamante", async () => {
    transcribeMock.mockRejectedValue(
      new VoiceError("voice_disabled", "La voz no está disponible."),
    );
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.supported).toBe(false));
    expect(result.current.state).toEqual({
      kind: "error",
      message: "La voz no está disponible.",
      code: "voice_disabled",
    });
  });

  it("con la lectura apagada en el backend, sigue en texto sin error ni más pedidos", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockRejectedValue(
      new VoiceError("voice_disabled", "La voz no está disponible."),
    );
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));
    expect(synthesizeMock).toHaveBeenCalledOnce();
  });

  it("si el mensaje no se pudo mandar, lo dice en vez de perder la toma", async () => {
    transcribeMock.mockResolvedValue("Hola");
    const onTranscript = vi
      .fn()
      .mockRejectedValue(new VoiceError("voice_not_sent", "No pude mandar lo que dijiste."));
    const { result } = renderHook(() => useVoice({ onTranscript }));

    await recordOnce(result.current.press);
    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "error",
        message: "No pude mandar lo que dijiste.",
        code: "voice_not_sent",
      }),
    );
  });

  it("si el turno no tiene respuesta para leer, vuelve a reposo sin pedir audio", async () => {
    transcribeMock.mockResolvedValue("Hola");
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue(null) }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.state.kind).toBe("idle"));
    expect(synthesizeMock).not.toHaveBeenCalled();
  });

  it("tocar mientras suena corta el audio y libera la URL", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(FakeAudio.last?.src).toBe("blob:voz"));
    await act(async () => result.current.press());

    expect(result.current.state.kind).toBe("idle");
    expect(FakeAudio.last?.pause).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:voz");
  });

  it("tocar antes de que llegue el audio corta el pedido", async () => {
    transcribeMock.mockResolvedValue("Hola");
    const signalOf = pendingSynthesis();
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));
    await act(async () => result.current.press());

    expect(signalOf()?.aborted).toBe(true);
    expect(result.current.state.kind).toBe("idle");
  });

  it("dismiss (un mensaje escrito) corta la lectura que suena", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(FakeAudio.last?.src).toBe("blob:voz"));
    act(() => result.current.dismiss());

    expect(result.current.state.kind).toBe("idle");
    expect(FakeAudio.last?.pause).toHaveBeenCalled();
  });

  it("si el navegador no deja reproducir (play rechazado), lo dice", async () => {
    transcribeMock.mockResolvedValue("Hola");
    let deliver: (audio: Blob) => void = () => {};
    synthesizeMock.mockReturnValue(new Promise((resolve) => (deliver = resolve)));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalled());
    FakeAudio.playRejectsOnce = new DOMException("sin gesto", "NotAllowedError");
    await act(async () => deliver(new Blob(["mp3"], { type: "audio/mpeg" })));
    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "error",
        message: "No pude reproducir la respuesta.",
      }),
    );
  });

  it("si el audio no se puede decodificar (onerror), lo dice", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["no-es-mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(FakeAudio.last?.onerror).not.toBeNull());
    act(() => FakeAudio.last?.onerror?.());
    expect(result.current.state).toEqual({
      kind: "error",
      message: "No pude reproducir la respuesta.",
    });
  });

  it("sin MediaRecorder no ofrece la voz", async () => {
    vi.stubGlobal("MediaRecorder", undefined);
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    expect(result.current.supported).toBe(false);
    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("idle");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  describe("al desmontar", () => {
    it("mientras graba, suelta el micrófono y no sube nada", async () => {
      const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

      await act(async () => result.current.press());
      now += 1000;
      unmount();
      expect(track.stop).toHaveBeenCalled();
      expect(transcribeMock).not.toHaveBeenCalled();
    });

    it("mientras pide permiso, suelta el micrófono que llega después", async () => {
      let grant: (stream: unknown) => void = () => {};
      getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)));
      const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

      act(() => result.current.press());
      unmount();
      await act(async () => grant({ getTracks: () => [track] }));
      expect(track.stop).toHaveBeenCalled();
      expect(FakeRecorder.last).toBeNull();
    });

    it("mientras transcribe, corta el pedido", async () => {
      let signal: AbortSignal | undefined;
      transcribeMock.mockImplementation((_audio, s) => {
        signal = s;
        return new Promise(() => {});
      });
      const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

      await recordOnce(result.current.press);
      unmount();
      expect(signal?.aborted).toBe(true);
    });

    it("mientras habla, corta el audio", async () => {
      transcribeMock.mockResolvedValue("Hola");
      synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
      const { result, unmount } = renderHook(() =>
        useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
      );

      await recordOnce(result.current.press);
      await waitFor(() => expect(FakeAudio.last?.src).toBe("blob:voz"));
      unmount();
      expect(FakeAudio.last?.pause).toHaveBeenCalled();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:voz");
    });
  });
});

describe("useVoice — bordes", () => {
  it("dismiss (un envío escrito) cancela un pedido de permiso, y el permiso tardío no graba", async () => {
    const audioSession = { type: "auto" };
    Object.defineProperty(navigator, "audioSession", { value: audioSession, configurable: true });
    let grant: (stream: unknown) => void = () => {};
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    act(() => result.current.press());
    act(() => result.current.dismiss());
    expect(result.current.state.kind).toBe("idle");

    await act(async () => grant({ getTracks: () => [track] }));
    expect(result.current.state.kind).toBe("idle");
    expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.last).toBeNull();
    // El permiso tardío no deja la sesión en playback con la voz en reposo.
    expect(audioSession.type).toBe("auto");
  });

  it("un AbortError que no pidió nadie se muestra (no queda trabada en transcribiendo)", async () => {
    transcribeMock.mockRejectedValue(new DOMException("cortado", "AbortError"));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.state.kind).toBe("error"));
  });

  it("lo mismo al pedir el audio de la respuesta", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockRejectedValue(new DOMException("cortado", "AbortError"));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "error",
        message: "No pude reproducir la respuesta.",
      }),
    );
  });

  it("la transcripción apagada sigue apagada en otra pantalla de la misma pestaña", async () => {
    transcribeMock.mockRejectedValue(
      new VoiceError("voice_disabled", "La voz no está disponible."),
    );
    const first = renderHook(() => useVoice({ onTranscript: vi.fn() }));
    await recordOnce(first.result.current.press);
    await waitFor(() => expect(first.result.current.supported).toBe(false));
    first.unmount();

    const second = renderHook(() => useVoice({ onTranscript: vi.fn() }));
    expect(second.result.current.supported).toBe(false);
  });

  it("la lectura apagada sigue apagada en otra pantalla de la misma pestaña", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockRejectedValue(
      new VoiceError("voice_disabled", "La voz no está disponible."),
    );
    const onTranscript = vi.fn().mockResolvedValue("Respuesta.");
    const first = renderHook(() => useVoice({ onTranscript }));
    await recordOnce(first.result.current.press);
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(first.result.current.state.kind).toBe("idle"));
    first.unmount();

    const second = renderHook(() => useVoice({ onTranscript }));
    await recordOnce(second.result.current.press);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(second.result.current.state.kind).toBe("idle"));
    expect(synthesizeMock).toHaveBeenCalledOnce();
  });

  it("un Escape que ya usó otro (defaultPrevented) no corta la toma", async () => {
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    act(() => {
      const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
      event.preventDefault();
      window.dispatchEvent(event);
    });
    expect(result.current.state.kind).toBe("recording");
  });

  it("la sesión de audio vuelve a auto al terminar de hablar y al desmontar", async () => {
    const audioSession = { type: "auto" };
    Object.defineProperty(navigator, "audioSession", { value: audioSession, configurable: true });
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result, unmount } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(FakeAudio.last?.src).toBe("blob:voz"));
    expect(audioSession.type).toBe("playback");

    act(() => FakeAudio.last?.onended?.());
    expect(result.current.state.kind).toBe("idle");
    expect(audioSession.type).toBe("auto");

    await act(async () => result.current.press());
    expect(audioSession.type).toBe("play-and-record");
    unmount();
    expect(audioSession.type).toBe("auto");
  });

  it("corta sola una toma webm a los 2 minutos", async () => {
    FakeRecorder.isTypeSupported = () => true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    transcribeMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(FakeRecorder.last?.mimeType).toBe("audio/webm;codecs=opus");
    now += 119_000;
    act(() => vi.advanceTimersByTime(120_000 - 1));
    expect(result.current.state.kind).toBe("recording");

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.state.kind).toBe("transcribing");
  });

  describe("al desmontar", () => {
    it("mientras espera la respuesta del chat, no pide el audio cuando llega", async () => {
      transcribeMock.mockResolvedValue("Hola");
      let answer: (reply: string) => void = () => {};
      const onTranscript = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
      const { result, unmount } = renderHook(() => useVoice({ onTranscript }));

      await recordOnce(result.current.press);
      await waitFor(() => expect(result.current.state.kind).toBe("waiting"));
      unmount();
      await act(async () => answer("Respuesta."));
      expect(synthesizeMock).not.toHaveBeenCalled();
    });

    it("con el audio de la respuesta pedido, corta el pedido", async () => {
      transcribeMock.mockResolvedValue("Hola");
      let signal: AbortSignal | undefined;
      synthesizeMock.mockImplementation((_text, s) => {
        signal = s;
        return new Promise(() => {});
      });
      const { result, unmount } = renderHook(() =>
        useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
      );

      await recordOnce(result.current.press);
      await waitFor(() => expect(synthesizeMock).toHaveBeenCalled());
      unmount();
      expect(signal?.aborted).toBe(true);
    });
  });
});

describe("useVoice — nivel (la pantalla de voz)", () => {
  /** Un `AudioContext` de mentira: el analizador devuelve una señal constante. */
  function stubMicContext(signal = 0.2) {
    const made: FakeContext[] = [];
    class FakeContext {
      state = "running";
      source = { connect: vi.fn(), disconnect: vi.fn() };
      analyser = {
        fftSize: 0,
        connect: vi.fn(),
        disconnect: vi.fn(),
        getFloatTimeDomainData: (out: Float32Array) => out.fill(signal),
      };
      createMediaStreamSource = vi.fn(() => this.source);
      createAnalyser = () => this.analyser;
      resume = vi.fn(() => Promise.resolve());
      close = vi.fn(() => {
        calls.push("closeContext");
        return Promise.resolve();
      });
      constructor() {
        made.push(this);
      }
    }
    vi.stubGlobal("AudioContext", FakeContext);
    return made;
  }

  /** Un `OfflineAudioContext` de mentira: decodifica a una rampa de 1 s (silencio → pico). */
  function stubDecoder(decode?: () => Promise<unknown>) {
    const ramp = new Float32Array(8000);
    for (let i = 0; i < ramp.length; i++) ramp[i] = i / ramp.length;
    class FakeOffline {
      decodeAudioData = () => {
        calls.push("decode");
        return decode
          ? decode()
          : Promise.resolve({ numberOfChannels: 1, sampleRate: 8000, getChannelData: () => ramp });
      };
    }
    vi.stubGlobal("OfflineAudioContext", FakeOffline);
    return { numberOfChannels: 1, sampleRate: 8000, getChannelData: () => ramp };
  }

  it("sin `meter` (el chat) no crea ningún contexto de audio ni mide", async () => {
    const made = stubMicContext();
    stubDecoder();
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("recording");
    expect(result.current.level()).toBeNull();
    now += 1000;
    await act(async () => result.current.press());
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));
    await act(async () => {});
    expect(result.current.level()).toBeNull();
    expect(made).toHaveLength(0);
    expect(calls).not.toContain("decode");
  });

  it("mide la toma sobre el mismo micrófono y cierra el contexto al terminarla", async () => {
    const made = stubMicContext(0.2);
    transcribeMock.mockResolvedValue("");
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn(), meter: true }));
    const level = result.current.level;
    expect(level()).toBeNull();

    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("recording");
    // Un solo pedido de micrófono: el medidor escucha el stream de la toma.
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(made).toHaveLength(1);
    const stream = await getUserMedia.mock.results[0]?.value;
    expect(made[0]?.createMediaStreamSource).toHaveBeenCalledWith(stream);
    // No va a los parlantes: el analizador no se conecta a nada.
    expect(made[0]?.analyser.connect).not.toHaveBeenCalled();
    const heard = level();
    expect(heard).toBeGreaterThan(0);
    expect(heard).toBeLessThanOrEqual(1);
    // La función es la misma entre renders: se lee desde un rAF.
    expect(result.current.level).toBe(level);

    now += 1000;
    await act(async () => result.current.press());
    expect(made[0]?.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalled();
    expect(level()).toBeNull();
  });

  it("con el contexto suspendido no inventa un nivel", async () => {
    const made = stubMicContext();
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn(), meter: true }));
    await act(async () => result.current.press());
    const context = made[0];
    if (!context) throw new Error("sin contexto");
    context.state = "suspended";
    expect(result.current.level()).toBeNull();
    context.state = "running";
    expect(result.current.level()).toBeGreaterThan(0);
  });

  it("al desmontar con la toma abierta, cierra el contexto", async () => {
    const made = stubMicContext();
    const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn(), meter: true }));
    await act(async () => result.current.press());
    unmount();
    expect(made[0]?.close).toHaveBeenCalledOnce();
  });

  it("la respuesta: 0 hasta que suena, después sigue la envolvente, y medir no demora el audio", async () => {
    stubMicContext();
    stubDecoder();
    transcribeMock.mockResolvedValue("Hola");
    let deliver: (audio: Blob) => void = () => {};
    synthesizeMock.mockImplementation(() => new Promise((resolve) => (deliver = resolve)));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta."), meter: true }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(synthesizeMock).toHaveBeenCalled());
    expect(result.current.state.kind).toBe("speaking");
    // El audio todavía no llegó: no suena nada.
    expect(result.current.level()).toBe(0);

    await act(async () => deliver(new Blob(["mp3"], { type: "audio/mpeg" })));
    await waitFor(() => expect(calls).toContain("decode"));
    await act(async () => {});
    // El contexto del micrófono ya se cerró y el audio se pidió antes de decodificar.
    expect(calls.indexOf("closeContext")).toBeLessThan(calls.lastIndexOf("play"));
    expect(calls.lastIndexOf("play")).toBeLessThan(calls.indexOf("decode"));

    const audio = FakeAudio.last;
    if (!audio) throw new Error("sin audio");
    audio.currentTime = 0;
    expect(result.current.level()).toBe(0);
    audio.currentTime = 0.5;
    const middle = result.current.level() ?? 0;
    audio.currentTime = 0.95;
    const end = result.current.level() ?? 0;
    expect(middle).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(middle);
    expect(end).toBeLessThanOrEqual(1);

    act(() => audio.onended?.());
    expect(result.current.state.kind).toBe("idle");
    expect(result.current.level()).toBeNull();
  });

  it("sin Web Audio (o si no se puede decodificar) no mide, y la voz sigue sin error", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result, unmount } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta."), meter: true }),
    );
    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("recording");
    expect(result.current.level()).toBeNull();
    now += 1000;
    await act(async () => result.current.press());
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));
    await act(async () => {});
    expect(result.current.level()).toBeNull();
    unmount();

    // Con Web Audio, pero un formato que no se deja decodificar.
    stubDecoder(() => Promise.reject(new Error("formato")));
    const again = renderHook(() => useVoice({ onTranscript: vi.fn(), meter: true }));
    await act(async () => again.result.current.speakReply("Respuesta."));
    await waitFor(() => expect(calls).toContain("decode"));
    await act(async () => {});
    expect(again.result.current.state.kind).toBe("speaking");
    expect(again.result.current.level()).toBeNull();
  });

  it("la envolvente de una respuesta interrumpida no pisa la que suena después", async () => {
    const decoded = stubDecoder();
    const pending: ((buffer: unknown) => void)[] = [];
    stubDecoder(() => new Promise((resolve) => pending.push(resolve)));
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn(), meter: true }));

    await act(async () => result.current.speakReply("Primera."));
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => result.current.press());
    expect(result.current.state.kind).toBe("idle");

    await act(async () => result.current.speakReply("Segunda."));
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => {});
    const audio = FakeAudio.last;
    if (!audio) throw new Error("sin audio");
    audio.currentTime = 0.9;
    // Llega tarde la de la primera: la segunda sigue sin envolvente.
    await act(async () => pending[0]?.(decoded));
    expect(result.current.level()).toBeNull();
    await act(async () => pending[1]?.(decoded));
    expect(result.current.level()).toBeGreaterThan(0);
  });
});
