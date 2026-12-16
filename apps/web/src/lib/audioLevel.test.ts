import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildEnvelope,
  decodeEnvelope,
  ENVELOPE_RATE,
  fallbackPulse,
  LEVEL_ATTACK_MS,
  LEVEL_RELEASE_MS,
  levelFromRms,
  MIC_CEIL_DB,
  MIC_FLOOR_DB,
  openMicMeter,
  rms,
  sampleEnvelope,
  smoothLevel,
} from "./audioLevel";

/** Un tono de `seconds` segundos a `amplitude`. */
function tone(seconds: number, sampleRate: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
  }
  return out;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rms", () => {
  it("es 0 sin muestras y en silencio", () => {
    expect(rms([])).toBe(0);
    expect(rms(new Float32Array(64))).toBe(0);
  });

  it("de una señal constante es su valor, y de un seno, la amplitud sobre raíz de 2", () => {
    expect(rms(new Float32Array(32).fill(-0.5))).toBeCloseTo(0.5, 6);
    expect(rms(tone(1, 8000, 0.8))).toBeCloseTo(0.8 / Math.SQRT2, 3);
  });
});

describe("levelFromRms", () => {
  const at = (db: number) => 10 ** (db / 20);

  it("el ruido de fondo no mueve nada y una voz firme llega a 1", () => {
    expect(levelFromRms(0)).toBe(0);
    expect(levelFromRms(Number.NaN)).toBe(0);
    expect(levelFromRms(at(MIC_FLOOR_DB - 6))).toBe(0);
    expect(levelFromRms(at(MIC_CEIL_DB))).toBeCloseTo(1, 6);
    expect(levelFromRms(1)).toBe(1);
  });

  it("entre el piso y el techo sube parejo en decibeles", () => {
    const mid = (MIC_FLOOR_DB + MIC_CEIL_DB) / 2;
    expect(levelFromRms(at(mid))).toBeCloseTo(0.5, 6);
    expect(levelFromRms(at(mid + 6))).toBeGreaterThan(levelFromRms(at(mid)));
  });
});

describe("buildEnvelope", () => {
  it("da unos 30 valores por segundo, normalizados al pico del audio", () => {
    const sampleRate = 48_000;
    const audio = concat(tone(1, sampleRate, 0.1), tone(1, sampleRate, 0.4));
    const envelope = buildEnvelope([audio], sampleRate);
    expect(envelope.rate).toBe(ENVELOPE_RATE);
    expect(envelope.values).toHaveLength(2 * ENVELOPE_RATE);
    expect(Math.max(...envelope.values)).toBeCloseTo(1, 2);
    // La parte baja (un cuarto del pico) queda en la raíz: la mitad.
    expect(envelope.values[10]).toBeCloseTo(0.5, 1);
    for (const v of envelope.values) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("el silencio entre palabras queda en 0", () => {
    const sampleRate = 8000;
    const audio = concat(tone(0.5, sampleRate, 0.5), new Float32Array(4000));
    const { values } = buildEnvelope([audio], sampleRate);
    expect(values[2]).toBeGreaterThan(0.9);
    expect(values.at(-1)).toBe(0);
  });

  it("un audio mudo o vacío no rompe: todo en 0, sin NaN", () => {
    expect([...buildEnvelope([new Float32Array(8000)], 8000).values].every((v) => v === 0)).toBe(
      true,
    );
    expect(buildEnvelope([], 8000).values).toHaveLength(0);
    expect(buildEnvelope([new Float32Array(0)], 8000).values).toHaveLength(0);
  });

  it("con dos canales mide los dos", () => {
    const left = tone(0.2, 8000, 0.5);
    const { values } = buildEnvelope([left, new Float32Array(left.length)], 8000);
    expect(Math.max(...values)).toBeCloseTo(1, 2);
  });
});

describe("sampleEnvelope", () => {
  const envelope = { rate: 10, values: new Float32Array([0, 1, 0.5]) };

  it("interpola entre dos valores", () => {
    expect(sampleEnvelope(envelope, 0)).toBe(0);
    expect(sampleEnvelope(envelope, 0.05)).toBeCloseTo(0.5, 6);
    expect(sampleEnvelope(envelope, 0.1)).toBeCloseTo(1, 6);
    expect(sampleEnvelope(envelope, 0.15)).toBeCloseTo(0.75, 6);
  });

  it("fuera del audio es 0", () => {
    expect(sampleEnvelope(envelope, -1)).toBe(0);
    expect(sampleEnvelope(envelope, 5)).toBe(0);
    expect(sampleEnvelope(envelope, Number.NaN)).toBe(0);
    expect(sampleEnvelope({ rate: 30, values: new Float32Array(0) }, 0.2)).toBe(0);
  });
});

describe("smoothLevel", () => {
  it("sube rápido y baja lento", () => {
    const up = smoothLevel(0, 1, 16);
    const down = 1 - smoothLevel(1, 0, 16);
    expect(up).toBeGreaterThan(down * 3);
    expect(up).toBeCloseTo(1 - Math.exp(-16 / LEVEL_ATTACK_MS), 6);
    expect(down).toBeCloseTo(1 - Math.exp(-16 / LEVEL_RELEASE_MS), 6);
  });

  it("no depende de la tasa de cuadros", () => {
    const oneStep = smoothLevel(0, 1, 32);
    const twoSteps = smoothLevel(smoothLevel(0, 1, 16), 1, 16);
    expect(twoSteps).toBeCloseTo(oneStep, 6);
  });

  it("llega al destino y nunca se sale de 0..1", () => {
    let level = 0;
    for (let i = 0; i < 200; i++) level = smoothLevel(level, 4, 16);
    expect(level).toBeCloseTo(1, 3);
    expect(smoothLevel(0.4, 0.9, 0)).toBe(0.4);
    expect(smoothLevel(Number.NaN, Number.NaN, 16)).toBe(0);
  });
});

describe("fallbackPulse", () => {
  it("queda entre 0 y 1, y al hablar late más que al escuchar", () => {
    let speaking = 0;
    let recording = 0;
    for (let t = 0; t < 4000; t += 16) {
      const s = fallbackPulse("speaking", t);
      const r = fallbackPulse("recording", t);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1);
      speaking = Math.max(speaking, s);
      recording = Math.max(recording, r);
    }
    expect(speaking).toBeGreaterThan(recording);
  });
});

describe("openMicMeter", () => {
  const stream = {} as MediaStream;

  it("sin Web Audio no hay medidor (y no rompe)", () => {
    expect(openMicMeter(stream)).toBeNull();
  });

  it("mide el micrófono que ya está abierto, sin mandarlo a la salida, y se cierra", () => {
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const analyser = {
      fftSize: 0,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData: (out: Float32Array) => out.fill(0.2),
    };
    const close = vi.fn(() => Promise.resolve());
    const createMediaStreamSource = vi.fn(() => source);
    class FakeContext {
      state = "running";
      destination = {};
      createMediaStreamSource = createMediaStreamSource;
      createAnalyser = () => analyser;
      resume = vi.fn(() => Promise.resolve());
      close = close;
    }
    vi.stubGlobal("AudioContext", FakeContext);

    const meter = openMicMeter(stream);
    expect(createMediaStreamSource).toHaveBeenCalledWith(stream);
    expect(source.connect).toHaveBeenCalledExactlyOnceWith(analyser);
    expect(analyser.connect).not.toHaveBeenCalled();
    expect(meter?.read()).toBeCloseTo(levelFromRms(0.2), 6);

    meter?.close();
    meter?.close();
    expect(close).toHaveBeenCalledOnce();
    expect(meter?.read()).toBeNull();
  });

  it("con el contexto suspendido (Safari) pide reanudarlo y no inventa un nivel", () => {
    const resume = vi.fn(() => Promise.reject(new Error("sin gesto")));
    class Suspended {
      state = "suspended";
      createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createAnalyser = () => ({ fftSize: 0, disconnect: vi.fn() });
      resume = resume;
      close = () => Promise.resolve();
    }
    vi.stubGlobal("AudioContext", Suspended);
    const meter = openMicMeter(stream);
    expect(resume).toHaveBeenCalledOnce();
    expect(meter?.read()).toBeNull();
  });

  it("si el navegador no deja armarlo, no hay medidor", () => {
    const close = vi.fn(() => Promise.resolve());
    class Broken {
      state = "running";
      createMediaStreamSource = () => {
        throw new Error("no");
      };
      close = close;
    }
    vi.stubGlobal("AudioContext", Broken);
    expect(openMicMeter(stream)).toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("decodeEnvelope", () => {
  const blob = { arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) } as Blob;

  it("sin Web Audio no hay envolvente", async () => {
    await expect(decodeEnvelope(blob)).resolves.toBeNull();
  });

  it("decodifica fuera de línea y arma la envolvente", async () => {
    const audio = tone(1, 8000, 0.5);
    class Offline {
      decodeAudioData = () =>
        Promise.resolve({
          numberOfChannels: 1,
          sampleRate: 8000,
          getChannelData: () => audio,
        });
    }
    vi.stubGlobal("OfflineAudioContext", Offline);
    const envelope = await decodeEnvelope(blob);
    expect(envelope?.values).toHaveLength(ENVELOPE_RATE + 1);
    expect(Math.max(...(envelope?.values ?? []))).toBeCloseTo(1, 2);
  });

  it("un audio que no se puede decodificar da null, sin tirar", async () => {
    class Offline {
      decodeAudioData = () => Promise.reject(new Error("formato"));
    }
    vi.stubGlobal("OfflineAudioContext", Offline);
    await expect(decodeEnvelope(blob)).resolves.toBeNull();
  });
});
