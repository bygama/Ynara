/**
 * El nivel de la voz (0..1) para la pantalla de voz: cuánto suena lo que dice la
 * persona (el micrófono de la toma) y lo que dice Ynara (el audio de la
 * respuesta). Lo usa `useVoice` y lo dibuja `VoiceScreen`, cuadro a cuadro.
 *
 * Arriba, lo puro (RMS, curva, envolvente, suavizado): sin navegador, con tests.
 * Abajo, las dos piezas que tocan Web Audio. Ninguna abre un micrófono ni
 * reproduce nada: miden lo que `useVoice` ya tiene.
 *
 * Regla 4a: el audio y los niveles no se loguean ni salen del navegador.
 */

/** Raíz de la media de los cuadrados de una ventana de muestras (−1..1). */
export function rms(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

/** Por debajo de esto es ruido de fondo: el nivel queda en 0. */
export const MIC_FLOOR_DB = -50;
/** Una voz firme cerca del micrófono: de acá para arriba el nivel es 1. */
export const MIC_CEIL_DB = -14;

/**
 * El RMS del micrófono llevado a 0..1. El micrófono no tiene un pico conocido,
 * así que se mide en decibeles entre un piso (el ruido de fondo no mueve nada) y
 * un techo: una voz baja ya se ve y una alta no satura antes de tiempo.
 */
export function levelFromRms(value: number, floorDb = MIC_FLOOR_DB, ceilDb = MIC_CEIL_DB): number {
  if (!(value > 0)) return 0;
  const db = 20 * Math.log10(value);
  const level = (db - floorDb) / (ceilDb - floorDb);
  return Math.max(0, Math.min(1, level));
}

/** La envolvente de un audio: su volumen en el tiempo, `rate` valores (0..1) por segundo. */
export type Envelope = { rate: number; values: Float32Array };

/** Valores por segundo de la envolvente: alcanza para un latido y pesa poco. */
export const ENVELOPE_RATE = 30;

/** Menos que esto (sobre el pico) es silencio entre palabras. */
const ENVELOPE_GATE = 0.02;

/**
 * La envolvente RMS de un audio ya decodificado (un `Float32Array` por canal),
 * normalizada a su propio pico. La raíz cuadrada del final acerca los valores a
 * cómo se oye: una consonante suave no desaparece al lado de una vocal.
 */
export function buildEnvelope(
  channels: readonly Float32Array[],
  sampleRate: number,
  rate = ENVELOPE_RATE,
): Envelope {
  const length = channels[0]?.length ?? 0;
  const size = Math.max(1, Math.floor(sampleRate / rate));
  const count = Math.ceil(length / size);
  const values = new Float32Array(count);
  let peak = 0;
  for (let w = 0; w < count; w++) {
    const from = w * size;
    const to = Math.min(length, from + size);
    let sum = 0;
    for (const channel of channels) {
      for (let i = from; i < to; i++) {
        const v = channel[i] ?? 0;
        sum += v * v;
      }
    }
    const value = Math.sqrt(sum / ((to - from) * channels.length));
    values[w] = value;
    if (value > peak) peak = value;
  }
  // Un audio mudo (o vacío) no tiene pico contra el que medir: todo en 0.
  if (!(peak > 1e-4)) return { rate, values: new Float32Array(count) };
  for (let w = 0; w < count; w++) {
    const v = (values[w] ?? 0) / peak;
    values[w] = v < ENVELOPE_GATE ? 0 : Math.sqrt(v);
  }
  return { rate, values };
}

/** El valor de la envolvente en el segundo `seconds` (interpolado); 0 fuera del audio. */
export function sampleEnvelope(envelope: Envelope, seconds: number): number {
  const { rate, values } = envelope;
  const at = seconds * rate;
  if (!Number.isFinite(at) || at < 0 || at > values.length) return 0;
  const i = Math.floor(at);
  const a = values[i] ?? 0;
  const b = values[i + 1] ?? 0;
  return a + (b - a) * (at - i);
}

/** Cuánto tarda en subir (ms): rápido, la esfera responde a la sílaba. */
export const LEVEL_ATTACK_MS = 45;
/** Cuánto tarda en bajar (ms): lento, no tiembla entre sílabas. */
export const LEVEL_RELEASE_MS = 260;

/**
 * Un paso del suavizado: de `prev` hacia `target` según el tiempo que pasó
 * (`dtMs`), con ataque rápido y caída lenta. No depende de la tasa de cuadros.
 */
export function smoothLevel(
  prev: number,
  target: number,
  dtMs: number,
  attackMs = LEVEL_ATTACK_MS,
  releaseMs = LEVEL_RELEASE_MS,
): number {
  const from = Number.isFinite(prev) ? prev : 0;
  const to = Number.isFinite(target) ? Math.max(0, Math.min(1, target)) : 0;
  if (!(dtMs > 0)) return from;
  const tau = to > from ? attackMs : releaseMs;
  return from + (to - from) * (1 - Math.exp(-dtMs / tau));
}

/**
 * El pulso de respaldo cuando no hay con qué medir (un navegador sin Web Audio,
 * una decodificación que falló): un vaivén suave al escuchar y un latido al
 * hablar. `t` es el reloj del cuadro, en ms.
 */
export function fallbackPulse(kind: "recording" | "speaking", t: number): number {
  return kind === "speaking"
    ? 0.35 + 0.3 * Math.abs(Math.sin(t / 130)) * (0.6 + 0.4 * Math.sin(t / 47))
    : 0.15 + 0.1 * Math.abs(Math.sin(t / 420));
}

/* ───────── Web Audio ───────── */

type AudioWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
  webkitOfflineAudioContext?: typeof OfflineAudioContext;
};

/** El medidor del micrófono de una toma. */
export type MicMeter = {
  /** El nivel de ahora (0..1), o `null` si el navegador no lo está midiendo. */
  read: () => number | null;
  /** Suelta los nodos y cierra el contexto. Se puede llamar más de una vez. */
  close: () => void;
};

/**
 * Mide el volumen de un `MediaStream` que ya está abierto (el de la toma): no
 * pide otro micrófono ni lo manda a los parlantes (el analizador no se conecta a
 * la salida). `null` si no hay Web Audio o no se pudo armar.
 *
 * Safari puede crear el contexto suspendido (nace después de un `await`, fuera
 * del gesto): mientras no esté corriendo, `read()` da `null` y quien dibuja usa
 * el pulso de respaldo.
 */
export function openMicMeter(stream: MediaStream): MicMeter | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
  if (!Ctor) return null;
  let context: AudioContext | null = null;
  try {
    context = new Ctor();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    if (context.state !== "running") {
      void context.resume().catch(() => {
        // Sigue suspendido: `read()` da `null`.
      });
    }
    const live = context;
    const floats = new Float32Array(analyser.fftSize);
    const bytes = new Uint8Array(analyser.fftSize);
    let closed = false;
    return {
      read: () => {
        if (closed || live.state !== "running") return null;
        if (typeof analyser.getFloatTimeDomainData === "function") {
          analyser.getFloatTimeDomainData(floats);
        } else {
          // Safari viejo: solo bytes (128 es el cero).
          analyser.getByteTimeDomainData(bytes);
          for (let i = 0; i < bytes.length; i++) floats[i] = ((bytes[i] ?? 128) - 128) / 128;
        }
        return levelFromRms(rms(floats));
      },
      close: () => {
        if (closed) return;
        closed = true;
        try {
          source.disconnect();
          analyser.disconnect();
        } catch {
          // Ya estaban sueltos.
        }
        void live.close().catch(() => {
          // Ya estaba cerrado.
        });
      },
    };
  } catch {
    void context?.close().catch(() => {
      // Nada que cerrar.
    });
    return null;
  }
}

/**
 * La envolvente del audio de una respuesta. Se decodifica una vez, con un
 * contexto fuera de línea: no abre la salida de audio ni toca la sesión de iOS
 * (el `<audio>` de `useVoice` sigue sonando por su lado, sin pasar por acá).
 * `null` si no hay Web Audio o el formato no se pudo decodificar.
 */
export async function decodeEnvelope(audio: Blob): Promise<Envelope | null> {
  if (typeof window === "undefined") return null;
  const Ctor = window.OfflineAudioContext ?? (window as AudioWindow).webkitOfflineAudioContext;
  if (!Ctor) return null;
  try {
    const data = await audio.arrayBuffer();
    const context = new Ctor(1, 1, 44_100);
    const buffer = await new Promise<AudioBuffer>((resolve, reject) => {
      // Las dos formas: Safari viejo solo conoce los callbacks y no devuelve promesa.
      const pending = context.decodeAudioData(data, resolve, reject) as
        | Promise<AudioBuffer>
        | undefined;
      pending?.then(resolve, reject);
    });
    const channels: Float32Array[] = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
    return buildEnvelope(channels, buffer.sampleRate);
  } catch {
    return null;
  }
}
