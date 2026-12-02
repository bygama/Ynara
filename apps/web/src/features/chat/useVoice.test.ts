import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { synthesize, transcribe } from "@/lib/voice";
import { useVoice } from "./useVoice";

/**
 * Tests de la máquina de estados de la voz. El navegador se falsea en la
 * frontera (micrófono, `MediaRecorder`, `<audio>`) y el cliente HTTP de la voz
 * se mockea entero: el wire lo cubre `lib/voice.test.ts`.
 */

vi.mock("@/lib/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voice")>()),
  transcribe: vi.fn(),
  synthesize: vi.fn(),
}));

const transcribeMock = vi.mocked(transcribe);
const synthesizeMock = vi.mocked(synthesize);

class FakeRecorder {
  static isTypeSupported = (type: string) => type === "audio/mp4";
  static last: FakeRecorder | null = null;
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? "audio/webm";
    FakeRecorder.last = this;
  }
  start() {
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
  src = "";
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  constructor() {
    FakeAudio.last = this;
  }
}

const track = { stop: vi.fn() };
const getUserMedia = vi.fn();

beforeEach(() => {
  FakeRecorder.last = null;
  FakeAudio.last = null;
  track.stop = vi.fn();
  getUserMedia.mockResolvedValue({ getTracks: () => [track] });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("Audio", FakeAudio);
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia },
    configurable: true,
  });
  URL.createObjectURL = vi.fn(() => "blob:voz");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

/** Toca el diamante dos veces: abre el micrófono y termina la toma. */
async function recordOnce(press: () => void) {
  await act(async () => press());
  expect(FakeRecorder.last?.state).toBe("recording");
  await act(async () => press());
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
    // Safari: se graba en el formato que sabe (mp4) y sube con ese tipo.
    expect(FakeRecorder.last?.mimeType).toBe("audio/mp4");

    await act(async () => result.current.press());
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));

    expect(track.stop).toHaveBeenCalled();
    expect(transcribeMock.mock.calls[0]?.[0].type).toBe("audio/mp4");
    expect(onTranscript).toHaveBeenCalledWith("Hola Ynara");
    // Se lee el texto sin el markdown.
    expect(synthesizeMock.mock.calls[0]?.[0]).toBe("Listo, agendado.");
    const audio = FakeAudio.last;
    expect(audio?.src).toBe("blob:voz");
    expect(audio?.play).toHaveBeenCalled();

    act(() => audio?.onended?.());
    expect(result.current.state.kind).toBe("idle");
  });

  it("sin permiso de micrófono queda en denied", async () => {
    getUserMedia.mockRejectedValue(new DOMException("no", "NotAllowedError"));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(result.current.state.kind).toBe("denied");

    // Al seguir por escrito, el aviso se va.
    act(() => result.current.dismiss());
    expect(result.current.state.kind).toBe("idle");
  });

  it("sin micrófono conectado muestra un error, no denied", async () => {
    getUserMedia.mockRejectedValue(new DOMException("no", "NotFoundError"));
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    expect(result.current.state).toEqual({ kind: "error", message: "No encontré un micrófono." });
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
    const { VoiceError } = await import("@/lib/voice");
    transcribeMock.mockRejectedValue(
      new VoiceError("voice_disabled", "La voz no está disponible."),
    );
    const { result } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await recordOnce(result.current.press);
    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "error",
        message: "La voz no está disponible.",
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

  it("tocar mientras habla corta la voz", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(FakeAudio.last?.play).toHaveBeenCalledTimes(2));
    await act(async () => result.current.press());

    expect(result.current.state.kind).toBe("idle");
    expect(FakeAudio.last?.pause).toHaveBeenCalled();
  });

  it("si el audio no se puede reproducir, lo dice", async () => {
    transcribeMock.mockResolvedValue("Hola");
    synthesizeMock.mockResolvedValue(new Blob(["no-es-mp3"], { type: "audio/mpeg" }));
    const { result } = renderHook(() =>
      useVoice({ onTranscript: vi.fn().mockResolvedValue("Respuesta.") }),
    );

    await recordOnce(result.current.press);
    await waitFor(() => expect(result.current.state.kind).toBe("speaking"));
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

  it("al desmontar suelta el micrófono", async () => {
    const { result, unmount } = renderHook(() => useVoice({ onTranscript: vi.fn() }));

    await act(async () => result.current.press());
    unmount();
    expect(track.stop).toHaveBeenCalled();
    expect(transcribeMock).not.toHaveBeenCalled();
  });
});
