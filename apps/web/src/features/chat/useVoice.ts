"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { pickRecordingType, speakableText, synthesize, transcribe, VoiceError } from "@/lib/voice";

/**
 * Modo voz del chat (ADR-029): grabar una toma, transcribirla en el backend,
 * mandarla como un mensaje más y leer la respuesta en voz alta.
 *
 * Una sola máquina de estados, un estado por vez:
 *
 *   idle → requesting (permiso) → recording → transcribing → waiting (Ynara
 *   responde por el chat) → speaking → idle
 *
 * con salidas a `denied` (sin permiso de micrófono) y `error` (mensaje para
 * mostrar). Desde `denied` y `error` se puede volver a empezar.
 *
 * Safari de iOS solo deja reproducir audio desde un gesto de la persona, y la
 * respuesta llega varios segundos después del toque. Por eso hay un único
 * `<audio>` que se "destraba" en el toque que arranca la toma (reproduce un
 * silencio) y se reusa para la respuesta. El micrófono se apaga apenas termina
 * la toma: con la captura abierta, iOS manda el audio al auricular.
 *
 * Regla 4a: ni el audio ni la transcripción se loguean.
 */

export type VoiceState =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "denied" }
  | { kind: "recording" }
  | { kind: "transcribing" }
  | { kind: "waiting" }
  | { kind: "speaking" }
  | { kind: "error"; message: string };

type Options = {
  /**
   * Manda la transcripción como mensaje y resuelve con el texto de la
   * respuesta para leer en voz alta, o `null` si no hay nada que leer (el
   * turno falló, se canceló o quedó degradado).
   */
  onTranscript: (text: string) => Promise<string | null>;
};

export type UseVoice = {
  state: VoiceState;
  /** `false` si el navegador no puede grabar (sin `MediaRecorder` o sin HTTPS). */
  supported: boolean;
  /** El toque del diamante: empieza, termina la toma o corta la voz según el estado. */
  press: () => void;
  /** Saca el aviso de `denied` o `error` (p. ej. al mandar un mensaje escrito). */
  dismiss: () => void;
};

/** Una toma larga se corta sola: con AAC de Safari, 2 MiB son unos minutos. */
export const MAX_RECORDING_MS = 120_000;
/** Bitrate pedido al grabador: voz clara y lejos del tope de 2 MiB. */
const RECORDING_BITS_PER_SECOND = 32_000;

const NOT_HEARD = "No te escuché. Probá de nuevo.";
const NO_MIC = "No encontré un micrófono.";
const MIC_FAILED = "No pude abrir el micrófono.";
const PLAYBACK_FAILED = "No pude reproducir la respuesta.";
const GENERIC = "No pude usar la voz. Probá de nuevo o escribime.";

const IDLE: VoiceState = { kind: "idle" };

export function isVoiceSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof window.MediaRecorder !== "undefined"
  );
}

/** Un WAV de 50 ms de silencio, para destrabar el `<audio>` dentro del gesto. */
function silentWav(): Blob {
  const samples = 400; // 50 ms a 8 kHz, 8 bits, mono
  const buffer = new ArrayBuffer(44 + samples);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, "data");
  view.setUint32(40, samples, true);
  new Uint8Array(buffer, 44).fill(128); // silencio en PCM de 8 bits
  return new Blob([buffer], { type: "audio/wav" });
}

function micErrorState(error: unknown): VoiceState {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return { kind: "denied" };
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return { kind: "error", message: NO_MIC };
  }
  return { kind: "error", message: MIC_FAILED };
}

/** El estado actual leído del ref: una función, así TS no lo da por fijo entre `await`s. */
function kindOf(ref: { current: VoiceState }): VoiceState["kind"] {
  return ref.current.kind;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function useVoice({ onTranscript }: Options): UseVoice {
  const [state, setStateRaw] = useState<VoiceState>(IDLE);
  const [supported] = useState(isVoiceSupported);

  // El estado también vive en un ref: `press` lo lee sin re-crearse y los
  // pasos async chequean que nadie lo haya cambiado mientras esperaban.
  const stateRef = useRef<VoiceState>(IDLE);
  const setState = useCallback((next: VoiceState) => {
    stateRef.current = next;
    setStateRaw(next);
  }, []);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const mountedRef = useRef(true);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unlockedRef = useRef(false);
  const silenceUrlRef = useRef<string | null>(null);
  const speechUrlRef = useRef<string | null>(null);

  const releaseMic = useCallback(() => {
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
  }, []);

  const releaseSpeech = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
    }
    if (speechUrlRef.current) URL.revokeObjectURL(speechUrlRef.current);
    speechUrlRef.current = null;
  }, []);

  /** Destraba el `<audio>` reproduciendo un silencio. Va DENTRO del gesto. */
  const unlockPlayback = useCallback(() => {
    if (!audioRef.current) audioRef.current = new Audio();
    if (unlockedRef.current) return;
    const audio = audioRef.current;
    silenceUrlRef.current ??= URL.createObjectURL(silentWav());
    audio.src = silenceUrlRef.current;
    unlockedRef.current = true;
    // jsdom y algunos navegadores viejos devuelven `undefined` en vez de una promesa.
    const played = audio.play() as Promise<void> | undefined;
    played?.catch(() => {
      unlockedRef.current = false;
    });
  }, []);

  const speak = useCallback(
    async (reply: string) => {
      const text = speakableText(reply);
      if (!text) {
        setState(IDLE);
        return;
      }
      setState({ kind: "speaking" });
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const audioBlob = await synthesize(text, controller.signal);
        if (controller.signal.aborted || kindOf(stateRef) !== "speaking") return;
        const audio = audioRef.current ?? new Audio();
        audioRef.current = audio;
        releaseSpeech();
        speechUrlRef.current = URL.createObjectURL(audioBlob);
        audio.onended = () => {
          releaseSpeech();
          if (kindOf(stateRef) === "speaking") setState(IDLE);
        };
        audio.onerror = () => {
          releaseSpeech();
          if (kindOf(stateRef) === "speaking") {
            setState({ kind: "error", message: PLAYBACK_FAILED });
          }
        };
        audio.src = speechUrlRef.current;
        await audio.play();
      } catch (error) {
        if (isAbort(error) || !mountedRef.current) return;
        if (kindOf(stateRef) !== "speaking") return;
        releaseSpeech();
        setState({
          kind: "error",
          message: error instanceof VoiceError ? error.message : PLAYBACK_FAILED,
        });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [releaseSpeech, setState],
  );

  const handleRecording = useCallback(
    async (audio: Blob) => {
      setState({ kind: "transcribing" });
      const controller = new AbortController();
      abortRef.current = controller;
      let text: string;
      try {
        text = await transcribe(audio, controller.signal);
      } catch (error) {
        if (isAbort(error) || !mountedRef.current) return;
        setState({
          kind: "error",
          message: error instanceof VoiceError ? error.message : GENERIC,
        });
        return;
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
      if (!mountedRef.current || kindOf(stateRef) !== "transcribing") return;
      if (!text) {
        setState({ kind: "error", message: NOT_HEARD });
        return;
      }
      setState({ kind: "waiting" });
      let reply: string | null;
      try {
        reply = await onTranscriptRef.current(text);
      } catch {
        reply = null;
      }
      if (!mountedRef.current || kindOf(stateRef) !== "waiting") return;
      if (reply) await speak(reply);
      else setState(IDLE);
    },
    [setState, speak],
  );

  const startRecording = useCallback(async () => {
    setState({ kind: "requesting" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      if (mountedRef.current) setState(micErrorState(error));
      return;
    }
    if (!mountedRef.current || kindOf(stateRef) !== "requesting") {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    streamRef.current = stream;

    const mimeType = pickRecordingType();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: RECORDING_BITS_PER_SECOND,
      });
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        releaseMic();
        setState({ kind: "error", message: MIC_FAILED });
        return;
      }
    }
    recorderRef.current = recorder;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      recorderRef.current = null;
      releaseMic();
      // Desmontado o descartado: la toma no se sube.
      if (!mountedRef.current || kindOf(stateRef) !== "recording") return;
      const type = recorder.mimeType || mimeType || chunks[0]?.type || "";
      void handleRecording(new Blob(chunks, { type }));
    };
    recorder.start(1000);
    setState({ kind: "recording" });
    stopTimerRef.current = setTimeout(() => {
      if (recorder.state !== "inactive") recorder.stop();
    }, MAX_RECORDING_MS);
  }, [handleRecording, releaseMic, setState]);

  const press = useCallback(() => {
    const current = kindOf(stateRef);
    if (current === "recording") {
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      return;
    }
    if (current === "speaking") {
      // Interrumpir: corta el pedido del audio si todavía no llegó y lo que suena.
      abortRef.current?.abort();
      releaseSpeech();
      setState(IDLE);
      return;
    }
    if (current === "requesting" || current === "transcribing" || current === "waiting") return;
    if (!supported) return;
    unlockPlayback();
    void startRecording();
  }, [releaseSpeech, setState, startRecording, supported, unlockPlayback]);

  const dismiss = useCallback(() => {
    const current = kindOf(stateRef);
    if (current === "denied" || current === "error") setState(IDLE);
  }, [setState]);

  // Al desmontar: sin micrófono abierto, sin pedidos en vuelo, sin audio sonando.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      releaseMic();
      releaseSpeech();
      if (silenceUrlRef.current) URL.revokeObjectURL(silenceUrlRef.current);
      silenceUrlRef.current = null;
    };
  }, [releaseMic, releaseSpeech]);

  return { state, supported, press, dismiss };
}
