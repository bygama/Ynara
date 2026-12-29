"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  decodeEnvelope,
  type Envelope,
  type MicMeter,
  openMicMeter,
  sampleEnvelope,
} from "@/lib/audioLevel";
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
 * mostrar). Desde `denied` y `error` se puede volver a empezar. Tocar el
 * diamante mientras pide permiso cancela (un permiso sin contestar no traba
 * nada), y Escape descarta una toma sin mandarla.
 *
 * Si la voz falla, el texto sigue andando (ADR-029): con el STT apagado en el
 * backend (`voice_disabled`) el diamante se esconde mientras dure la pestaña;
 * con el TTS apagado, las respuestas dejan de pedirse en audio, sin error.
 *
 * Safari de iOS solo deja reproducir audio desde un gesto de la persona, y la
 * respuesta llega varios segundos después del toque. Por eso hay un único
 * `<audio>` que se "destraba" en el toque que arranca la toma (reproduce un
 * silencio; si eso falla, se reintenta en el toque que la termina) y se reusa
 * para la respuesta. El micrófono se apaga apenas termina la toma y, donde
 * existe `navigator.audioSession`, la sesión vuelve a `playback`: con la
 * captura abierta, iOS manda el audio al auricular. En reposo vuelve a `auto`,
 * para no dejarle ese modo al resto de la página.
 *
 * Con `meter` (la pantalla de voz) se mide además cuánto suena la toma y la
 * respuesta, para dibujarlo (`level`): el micrófono, con un analizador sobre el
 * mismo stream de la toma (nunca un segundo `getUserMedia`), y la respuesta,
 * con una envolvente que se decodifica aparte del `<audio>`, que no pasa por
 * Web Audio (así el destrabe de iOS queda como está). El chat no lo pide y no
 * crea ningún contexto de audio.
 *
 * Regla 4a: ni el audio, ni la transcripción, ni los niveles se loguean.
 */

export type VoiceState =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "denied" }
  | { kind: "recording" }
  | { kind: "transcribing" }
  | { kind: "waiting" }
  | { kind: "speaking" }
  /** `code`: el del backend (`VoiceError`), para quien quiera decirlo a su manera. */
  | { kind: "error"; message: string; code?: string };

type Options = {
  /**
   * Manda la transcripción como mensaje y resuelve con el texto de la
   * respuesta para leer en voz alta, o `null` si no hay nada que leer (el
   * turno falló, se canceló, quedó degradado o se cortó). Si no pudo mandarla,
   * tira un `VoiceError` y su mensaje se muestra.
   */
  onTranscript: (text: string) => Promise<string | null>;
  /**
   * Mide el nivel de la toma y de la respuesta (`level`). Lo pide la pantalla de
   * voz, que lo dibuja; sin esto no se crea ningún contexto de audio.
   */
  meter?: boolean;
};

/**
 * El nivel de ahora, de 0 a 1: la voz de la persona mientras graba, la de Ynara
 * mientras suena (0 hasta que arranca el audio). `null` si no hay con qué
 * medirlo (sin `meter`, sin Web Audio, la decodificación falló o todavía no
 * terminó): quien dibuja usa su pulso de respaldo. Es una función estable, para
 * leer cuadro a cuadro sin pasar por el estado de React.
 */
export type VoiceLevel = () => number | null;

export type UseVoice = {
  state: VoiceState;
  /**
   * `false` si el navegador no puede grabar (sin `MediaRecorder` o sin HTTPS)
   * o si el backend tiene la transcripción apagada.
   */
  supported: boolean;
  /**
   * El toque del diamante: empieza o termina la toma, cancela el pedido de
   * permiso o corta la voz, según el estado.
   */
  press: () => void;
  /** Descarta la toma en curso (o el pedido de permiso) sin mandar nada. */
  cancel: () => void;
  /**
   * Corta la voz si está sonando, cancela un pedido de permiso sin contestar y
   * saca el aviso de `denied` o `error`. Se llama antes de cualquier envío que
   * no sea de la voz (escrito, prompt sugerido, reintento).
   */
  dismiss: () => void;
  /**
   * Lee en voz alta la respuesta a un mensaje escrito («Leer las respuestas»).
   * Solo con la voz en reposo: si hay una toma, otra lectura o un aviso en
   * curso, no hace nada. Va por el mismo `/v1/voice/speech` que la voz.
   * `asked`: la persona pidió esta («Escuchar»), así que si no se puede, se dice.
   */
  speakReply: (reply: string, options?: { asked?: boolean }) => void;
  /**
   * Destraba el `<audio>` dentro de un gesto (el envío de un mensaje), para que
   * Safari de iOS deje sonar la respuesta que llega después.
   */
  unlock: () => void;
};

/**
 * Hay una toma en curso que un envío escrito haría perder: grabando,
 * transcribiendo o esperando la respuesta. El pedido de permiso no cuenta: si
 * nadie lo contesta, el texto tiene que seguir andando.
 */
export function isVoiceTakeBusy(state: VoiceState | undefined): boolean {
  const kind = state?.kind;
  return kind === "recording" || kind === "transcribing" || kind === "waiting";
}

/** Una toma de menos de esto es un toque sin querer: no se sube. */
export const MIN_RECORDING_MS = 500;

/**
 * Corte automático de una toma, según lo que pese por segundo. Opus de
 * Chrome y Firefox respeta los 32 kbps pedidos (2 MiB son unos 8 minutos).
 * Safari graba AAC en mp4 y puede ignorar el bitrate: a 192 kbps, 2 MiB son
 * unos 87 s, así que ahí (y si no se sabe el formato) se corta antes.
 */
export function maxRecordingMs(mimeType: string): number {
  return /webm|ogg/.test(mimeType) ? 120_000 : 60_000;
}

/** Bitrate pedido al grabador: voz clara y lejos del tope de 2 MiB. */
const RECORDING_BITS_PER_SECOND = 32_000;

const NOT_HEARD = "No te escuché. Probá de nuevo.";
const NO_MIC = "No encontré un micrófono.";
const MIC_FAILED = "No pude abrir el micrófono.";
const PLAYBACK_FAILED = "No pude reproducir la respuesta.";
const GENERIC = "No pude usar la voz. Probá de nuevo o escribime.";
const READING_OFF = "La lectura en voz alta no está disponible ahora.";

/**
 * Cuántos audios ya pedidos se guardan, en memoria y mientras dure la pantalla:
 * escuchar otra vez una respuesta no vuelve a gastar la cuota del día.
 */
const MAX_KEPT_SPEECH = 8;

const IDLE: VoiceState = { kind: "idle" };

/**
 * Lo que el backend dijo que tiene apagado (`voice_disabled`). Vive en el
 * módulo: dura lo que dura la pestaña, no lo que dura una pantalla de chat.
 */
const backendOff = { stt: false, tts: false };

/** Vuelve a ofrecer la voz entera. Para los tests (y un futuro cierre de sesión). */
export function resetVoiceBackendOff(): void {
  backendOff.stt = false;
  backendOff.tts = false;
}

export function isVoiceSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof window.MediaRecorder !== "undefined"
  );
}

/** Un WAV de 50 ms de silencio, para destrabar el `<audio>` dentro del gesto. */
/**
 * La URL del silencio del destrabe: una sola por página y nunca se revoca (son
 * 444 bytes). Revocarla al desmontar la cortaba antes de que el `<audio>` la
 * pidiera (el doble montaje de StrictMode, o cerrar la voz enseguida) y la
 * consola marcaba `ERR_FILE_NOT_FOUND`.
 */
let silenceUrl: string | null = null;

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

/**
 * `navigator.audioSession` (Safari 16.4+): el tipo de sesión decide por dónde
 * sale el audio en iOS. No está en los tipos del DOM; donde no existe, no-op.
 */
function setAudioSession(type: "play-and-record" | "playback" | "auto"): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (!session) return;
  try {
    session.type = type;
  } catch {
    // Un tipo no soportado no rompe la voz.
  }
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

/** La voz no está haciendo nada: la sesión de audio vuelve a `auto`. */
function isResting(kind: VoiceState["kind"]): boolean {
  return kind === "idle" || kind === "denied" || kind === "error";
}

/** El error de un pedido de voz: el mensaje del backend (y su `code`) o el respaldo. */
function failedState(error: unknown, fallback: string): VoiceState {
  return error instanceof VoiceError
    ? { kind: "error", message: error.message, code: error.code }
    : { kind: "error", message: fallback };
}

function isVoiceDisabled(error: unknown): boolean {
  return error instanceof VoiceError && error.code === "voice_disabled";
}

export function useVoice({
  onTranscript,
  meter = false,
}: Options): UseVoice & { level: VoiceLevel } {
  const [state, setStateRaw] = useState<VoiceState>(IDLE);
  const [browserSupported] = useState(isVoiceSupported);
  // El backend tiene la transcripción apagada: el diamante no vuelve en esta pestaña.
  const [sttOff, setSttOff] = useState(() => backendOff.stt);
  const supported = browserSupported && !sttOff;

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
  const discardRef = useRef(false);
  const startedAtRef = useRef(0);
  /** Sube en cada pedido de micrófono: un permiso que llega tarde no pisa el intento actual. */
  const attemptRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unlockedRef = useRef(false);
  const speechUrlRef = useRef<string | null>(null);
  /** El audio ya pedido, por lo que dice. */
  const keptSpeechRef = useRef(new Map<string, Blob>());
  // El nivel (solo con `meter`): el medidor de la toma, la envolvente de la
  // respuesta que suena y si ya arrancó.
  const meterOnRef = useRef(meter);
  meterOnRef.current = meter;
  const micMeterRef = useRef<MicMeter | null>(null);
  const envelopeRef = useRef<Envelope | null>(null);
  /** Sube en cada lectura: una envolvente que llega tarde no pisa la que suena ahora. */
  const speechRef = useRef(0);
  const playingRef = useRef(false);

  const releaseMic = useCallback(() => {
    // El contexto del medidor se cierra con la toma, antes de que suene la respuesta.
    micMeterRef.current?.close();
    micMeterRef.current = null;
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    stopTimerRef.current = null;
    const stream = streamRef.current;
    streamRef.current = null;
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (stream) setAudioSession("playback");
  }, []);

  const releaseSpeech = useCallback(() => {
    speechRef.current += 1;
    envelopeRef.current = null;
    playingRef.current = false;
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
    }
    if (speechUrlRef.current) URL.revokeObjectURL(speechUrlRef.current);
    speechUrlRef.current = null;
  }, []);

  /** Corta lo que suena y el pedido del audio si todavía no llegó. */
  const stopSpeaking = useCallback(() => {
    abortRef.current?.abort();
    releaseSpeech();
  }, [releaseSpeech]);

  /** Destraba el `<audio>` reproduciendo un silencio. Va DENTRO del gesto, antes de cualquier `await`. */
  const unlockPlayback = useCallback(() => {
    if (!audioRef.current) audioRef.current = new Audio();
    if (unlockedRef.current) return;
    const audio = audioRef.current;
    silenceUrl ??= URL.createObjectURL(silentWav());
    audio.src = silenceUrl;
    unlockedRef.current = true;
    // jsdom y algunos navegadores viejos devuelven `undefined` en vez de una promesa.
    const played = audio.play() as Promise<void> | undefined;
    played?.catch(() => {
      // Rechazado (p. ej. getUserMedia lo interrumpió): se reintenta en el
      // próximo gesto, el toque que termina la toma.
      unlockedRef.current = false;
    });
  }, []);

  const speak = useCallback(
    async (reply: string, { quietBlocked = false, asked = false } = {}) => {
      const text = speakableText(reply);
      if (!text || backendOff.tts) {
        setState(asked ? { kind: "error", message: READING_OFF } : IDLE);
        return;
      }
      setState({ kind: "speaking" });
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const kept = keptSpeechRef.current;
        const audioBlob = kept.get(text) ?? (await synthesize(text, controller.signal));
        kept.set(text, audioBlob);
        if (kept.size > MAX_KEPT_SPEECH) {
          for (const oldest of kept.keys()) {
            kept.delete(oldest);
            break;
          }
        }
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
        const played = audio.play();
        if (meterOnRef.current) {
          // En paralelo, con el audio ya pedido: medir nunca demora la voz.
          const speech = speechRef.current;
          void decodeEnvelope(audioBlob).then((envelope) => {
            if (speech === speechRef.current) envelopeRef.current = envelope;
          });
        }
        await played;
        if (!controller.signal.aborted && kindOf(stateRef) === "speaking") {
          playingRef.current = true;
        }
      } catch (error) {
        // Callado solo si cortamos nosotros (tocar, un envío escrito, desmontar).
        // Cualquier otro rechazo, aunque se llame AbortError, se muestra.
        if (controller.signal.aborted || !mountedRef.current) return;
        if (kindOf(stateRef) !== "speaking") return;
        releaseSpeech();
        // Una respuesta escrita que el navegador no deja sonar sin gesto: no es
        // un error de la voz, solo no se lee.
        if (quietBlocked && error instanceof DOMException && error.name === "NotAllowedError") {
          setState(IDLE);
          return;
        }
        if (isVoiceDisabled(error)) {
          // Lectura apagada en el backend: se sigue en texto, sin aviso.
          backendOff.tts = true;
          setState(asked ? { kind: "error", message: READING_OFF } : IDLE);
          return;
        }
        setState(failedState(error, PLAYBACK_FAILED));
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
        if (controller.signal.aborted || !mountedRef.current) return;
        if (isVoiceDisabled(error)) {
          backendOff.stt = true;
          setSttOff(true);
        }
        setState(failedState(error, GENERIC));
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
      } catch (error) {
        if (!mountedRef.current || kindOf(stateRef) !== "waiting") return;
        setState(failedState(error, GENERIC));
        return;
      }
      if (!mountedRef.current || kindOf(stateRef) !== "waiting") return;
      if (reply) await speak(reply);
      else setState(IDLE);
    },
    [setState, speak],
  );

  const startRecording = useCallback(async () => {
    const attempt = ++attemptRef.current;
    // Sigue vigente si no se desmontó, no se canceló y no arrancó otro pedido
    // (tocar, cancelar y volver a tocar antes de que conteste el primero).
    const current = () =>
      mountedRef.current && attempt === attemptRef.current && kindOf(stateRef) === "requesting";
    setState({ kind: "requesting" });
    setAudioSession("play-and-record");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      if (!current()) return;
      setAudioSession("playback");
      setState(micErrorState(error));
      return;
    }
    // Desmontado o cancelado mientras se pedía el permiso: se suelta ya.
    if (!current()) {
      for (const track of stream.getTracks()) track.stop();
      // La sesión de audio es de quien esté pidiendo o grabando ahora; si la
      // voz quedó en reposo (se canceló), vuelve a la de siempre.
      if (isResting(kindOf(stateRef))) setAudioSession("auto");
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
    discardRef.current = false;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      recorderRef.current = null;
      releaseMic();
      // Desmontado o descartado (Escape): la toma no se sube.
      if (!mountedRef.current || kindOf(stateRef) !== "recording") return;
      if (discardRef.current) {
        setState(IDLE);
        return;
      }
      // Un toque sin querer: ni se sube ni gasta cuota.
      if (performance.now() - startedAtRef.current < MIN_RECORDING_MS) {
        setState(IDLE);
        return;
      }
      const type = recorder.mimeType || mimeType || chunks[0]?.type || "";
      void handleRecording(new Blob(chunks, { type }));
    };
    try {
      // Sin timeslice: la toma se junta entera al final. Con timeslice, Safari
      // de iOS arma un mp4 fragmentado que el STT puede rechazar.
      recorder.start();
    } catch {
      recorder.onstop = null;
      recorderRef.current = null;
      releaseMic();
      setState({ kind: "error", message: MIC_FAILED });
      return;
    }
    startedAtRef.current = performance.now();
    if (meterOnRef.current) micMeterRef.current = openMicMeter(stream);
    setState({ kind: "recording" });
    stopTimerRef.current = setTimeout(
      () => {
        if (recorder.state !== "inactive") recorder.stop();
      },
      maxRecordingMs(recorder.mimeType || mimeType || ""),
    );
  }, [handleRecording, releaseMic, setState]);

  const cancel = useCallback(() => {
    const current = kindOf(stateRef);
    if (current === "requesting") {
      // El stream que llegue tarde se suelta en `startRecording`.
      setAudioSession("auto");
      setState(IDLE);
      return;
    }
    if (current === "recording") {
      discardRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
    }
  }, [setState]);

  const press = useCallback(() => {
    const current = kindOf(stateRef);
    if (current === "recording") {
      // Este toque también es un gesto: si el destrabe del arranque falló, se reintenta.
      unlockPlayback();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") recorder.stop();
      return;
    }
    if (current === "requesting") {
      cancel();
      return;
    }
    if (current === "speaking") {
      stopSpeaking();
      setState(IDLE);
      return;
    }
    if (current === "transcribing" || current === "waiting") return;
    if (!supported) return;
    unlockPlayback();
    void startRecording();
  }, [cancel, setState, startRecording, stopSpeaking, supported, unlockPlayback]);

  const speakReply = useCallback(
    (reply: string, { asked = false }: { asked?: boolean } = {}) => {
      if (!mountedRef.current || kindOf(stateRef) !== "idle") return;
      void speak(reply, { quietBlocked: !asked, asked });
    },
    [speak],
  );

  const dismiss = useCallback(() => {
    const current = kindOf(stateRef);
    if (current === "requesting") {
      // Un permiso que se conceda después no arranca una toma en medio del envío.
      cancel();
      return;
    }
    if (current === "speaking") {
      stopSpeaking();
      setState(IDLE);
      return;
    }
    if (current === "denied" || current === "error") setState(IDLE);
  }, [cancel, setState, stopSpeaking]);

  const level = useCallback<VoiceLevel>(() => {
    const current = kindOf(stateRef);
    if (current === "recording") return micMeterRef.current?.read() ?? null;
    if (current !== "speaking" || !meterOnRef.current) return null;
    // El audio todavía no llegó: no suena nada, y no se inventa un pulso.
    if (!playingRef.current) return 0;
    const envelope = envelopeRef.current;
    const audio = audioRef.current;
    return envelope && audio ? sampleEnvelope(envelope, audio.currentTime) : null;
  }, []);

  // Escape descarta la toma (o el pedido de permiso) sin mandarla.
  const listening = state.kind === "recording" || state.kind === "requesting";
  useEffect(() => {
    if (!listening) return;
    const onKey = (event: KeyboardEvent) => {
      // Un Escape que ya usó otro (un menú, un diálogo) no corta la toma.
      if (event.key === "Escape" && !event.defaultPrevented) cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listening, cancel]);

  // En reposo la sesión de audio vuelve a la de siempre: `playback` y
  // `play-and-record` son solo para la toma y la lectura.
  const resting = isResting(state.kind);
  useEffect(() => {
    // Releído del ref: un toque entre el render y el efecto ya pudo arrancar
    // otra toma, y su `play-and-record` no se pisa.
    if (resting && isResting(kindOf(stateRef))) setAudioSession("auto");
  }, [resting]);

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
      setAudioSession("auto");
    };
  }, [releaseMic, releaseSpeech]);

  return { state, supported, press, cancel, dismiss, speakReply, unlock: unlockPlayback, level };
}
