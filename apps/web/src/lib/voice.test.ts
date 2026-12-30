import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyUnauthorized, SessionChangedError, tryRefreshSession } from "@/lib/api";
import { useUserStore } from "@/stores/user";
import {
  pickRecordingType,
  speakableText,
  synthesize,
  transcribe,
  uploadContentType,
  VOICE_MAX_AUDIO_BYTES,
  VOICE_REQUEST_TIMEOUT_MS,
  VoiceError,
  voiceErrorFrom,
} from "./voice";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  tryRefreshSession: vi.fn(),
  notifyUnauthorized: vi.fn(),
}));

/** Lo mismo que hace `vitest.setup`: el fetch se mockea en la frontera. */
function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(tryRefreshSession).mockReset();
  vi.mocked(notifyUnauthorized).mockReset();
});

describe("pickRecordingType", () => {
  it("prefiere webm/opus cuando el navegador lo graba (Chrome, Firefox)", () => {
    expect(pickRecordingType(() => true)).toBe("audio/webm;codecs=opus");
  });

  it("cae a mp4 en Safari, que no graba webm", () => {
    expect(pickRecordingType((type) => type === "audio/mp4")).toBe("audio/mp4");
  });

  it("devuelve undefined si no sabe ninguno (elige el navegador)", () => {
    expect(pickRecordingType(() => false)).toBeUndefined();
  });
});

describe("uploadContentType", () => {
  it("saca los parámetros y deja el tipo base de la allowlist", () => {
    expect(uploadContentType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(uploadContentType("audio/mp4")).toBe("audio/mp4");
  });

  it("rechaza lo que el backend no acepta", () => {
    expect(uploadContentType("video/webm")).toBeNull();
    expect(uploadContentType("")).toBeNull();
  });
});

describe("voiceErrorFrom", () => {
  it("usa el code y el message del backend", async () => {
    const error = await voiceErrorFrom(
      json({ detail: { code: "voice_quota_exceeded", message: "Llegaste al límite." } }, 429),
    );
    expect(error).toBeInstanceOf(VoiceError);
    expect(error.code).toBe("voice_quota_exceeded");
    expect(error.message).toBe("Llegaste al límite.");
    expect(error.status).toBe(429);
  });

  it("traduce el rate-limit genérico (detail de texto)", async () => {
    const error = await voiceErrorFrom(json({ detail: "Too many requests" }, 429));
    expect(error.code).toBe("rate_limited");
  });

  it("cae a un mensaje neutro si el body no es JSON", async () => {
    const error = await voiceErrorFrom(new Response("Internal Server Error", { status: 500 }));
    expect(error.code).toBe("voice_error");
    expect(error.message).toMatch(/escribime/);
  });
});

describe("transcribe", () => {
  it("sube el audio crudo con su tipo base y devuelve el texto", async () => {
    const fetchMock = stubFetch(json({ text: "  Hola Ynara  " }));
    const audio = new Blob(["abc"], { type: "audio/webm;codecs=opus" });

    await expect(transcribe(audio)).resolves.toBe("Hola Ynara");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/v1\/voice\/transcriptions$/);
    expect(init.method).toBe("POST");
    expect(init.body).toBe(audio);
    expect(new Headers(init.headers).get("Content-Type")).toBe("audio/webm");
  });

  it("no sube un audio vacío, de otro tipo o más grande que el tope", async () => {
    const fetchMock = stubFetch();
    await expect(transcribe(new Blob([], { type: "audio/webm" }))).rejects.toMatchObject({
      code: "audio_empty",
    });
    await expect(transcribe(new Blob(["x"], { type: "video/mp4" }))).rejects.toMatchObject({
      code: "unsupported_media_type",
    });
    const big = new Blob([new Uint8Array(VOICE_MAX_AUDIO_BYTES + 1)], { type: "audio/mp4" });
    await expect(transcribe(big)).rejects.toMatchObject({ code: "audio_too_large" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("propaga el error del backend con su mensaje", async () => {
    stubFetch(
      json({ detail: { code: "voice_disabled", message: "La voz no está disponible." } }, 503),
    );
    await expect(transcribe(new Blob(["a"], { type: "audio/mp4" }))).rejects.toMatchObject({
      code: "voice_disabled",
      message: "La voz no está disponible.",
    });
  });
});

describe("sesión y timeout", () => {
  const audio = () => new Blob(["a"], { type: "audio/mp4" });

  it("con un 401 refresca la sesión y reintenta con el token nuevo", async () => {
    vi.mocked(tryRefreshSession).mockResolvedValue("token-nuevo");
    const fetchMock = stubFetch(json({ detail: "expirado" }, 401), json({ text: "Hola" }));

    await expect(transcribe(audio())).resolves.toBe("Hola");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retry = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(new Headers(retry.headers).get("Authorization")).toBe("Bearer token-nuevo");
    expect(notifyUnauthorized).not.toHaveBeenCalled();
  });

  it("si el refresco no alcanza, avisa que la sesión venció", async () => {
    vi.mocked(tryRefreshSession).mockResolvedValue(null);
    stubFetch(json({ detail: "expirado" }, 401));

    await expect(synthesize("Hola")).rejects.toMatchObject({ status: 401 });
    expect(notifyUnauthorized).toHaveBeenCalledOnce();
    expect(notifyUnauthorized).toHaveBeenCalledWith(null);

    // Dice cuál se rechazó: si la sesión ya tiene otro, no se cierra.
    vi.mocked(tryRefreshSession).mockResolvedValue("a2");
    stubFetch(json({}, 401), json({}, 401));
    await expect(synthesize("Hola")).rejects.toMatchObject({ status: 401 });
    expect(notifyUnauthorized).toHaveBeenLastCalledWith("a2");
  });

  it("si no se pudo refrescar por la red, falla la voz y no la sesión", async () => {
    const offline = new TypeError("Failed to fetch");
    vi.mocked(tryRefreshSession).mockRejectedValue(offline);
    stubFetch(json({ detail: "expirado" }, 401));

    await expect(transcribe(audio())).rejects.toBe(offline);
    expect(notifyUnauthorized).not.toHaveBeenCalled();
  });

  it("si la respuesta llega cuando ya hay otra cuenta, no se entrega", async () => {
    useUserStore.setState({ userId: "a" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        useUserStore.setState({ userId: "b" });
        return json({ text: "lo que dijo A" });
      }),
    );
    await expect(transcribe(audio())).rejects.toBeInstanceOf(SessionChangedError);
    useUserStore.getState().reset();
  });

  it("si en el medio entró otra cuenta, no manda el audio con su sesión ni se la cierra", async () => {
    useUserStore.setState({ userId: "a" });
    const fetchMock = vi.fn(async () => {
      useUserStore.setState({ userId: "b" });
      return json({ detail: "expirado" }, 401);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(transcribe(audio())).rejects.toBeInstanceOf(SessionChangedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tryRefreshSession).not.toHaveBeenCalled();
    expect(notifyUnauthorized).not.toHaveBeenCalled();
    useUserStore.getState().reset();
  });

  /**
   * Un fetch que cuelga hasta que lo cortan y rechaza con un `AbortError`
   * genérico, como algunos motores (Safari sin `AbortSignal.any`), sin el
   * `TimeoutError` del motivo.
   */
  function hangingFetch() {
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal;
          const fail = () => reject(new DOMException("cortado", "AbortError"));
          if (signal?.aborted) fail();
          else signal?.addEventListener("abort", fail, { once: true });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** Corre `run` con los timers falsos, y la deja colgando hasta avanzar el reloj. */
  async function withFakeClock(run: () => Promise<void>) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  }

  it("vence a los 70 s aunque el motor no diga TimeoutError", async () => {
    await withFakeClock(async () => {
      const fetchMock = hangingFetch();
      const pending = transcribe(audio());
      const outcome = pending.then(
        () => "resolvió",
        (error: unknown) => error,
      );

      await vi.advanceTimersByTimeAsync(VOICE_REQUEST_TIMEOUT_MS - 1);
      const signal = (fetchMock.mock.calls[0]?.[1] as RequestInit).signal;
      // La señal del plazo es la que llega al fetch.
      expect(signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      expect(await outcome).toMatchObject({ code: "voice_timeout" });
    });
  });

  it("el corte de quien llama sigue cortando y no se disfraza de timeout", async () => {
    hangingFetch();
    const controller = new AbortController();
    const pending = synthesize("Hola", controller.signal);

    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("una señal que ya llega cortada corta el pedido al instante", async () => {
    const fetchMock = hangingFetch();
    const controller = new AbortController();
    controller.abort();

    await expect(transcribe(audio(), controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(true);
  });

  it("no depende de AbortSignal.any ni de AbortSignal.timeout (Safari < 17.4)", async () => {
    const { any, timeout } = AbortSignal;
    Object.assign(AbortSignal, { any: undefined, timeout: undefined });
    try {
      await withFakeClock(async () => {
        hangingFetch();
        const late = transcribe(audio(), new AbortController().signal).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(VOICE_REQUEST_TIMEOUT_MS);
        expect(await late).toMatchObject({ code: "voice_timeout" });

        const controller = new AbortController();
        const cut = transcribe(audio(), controller.signal).catch((e: unknown) => e);
        controller.abort();
        expect(await cut).toMatchObject({ name: "AbortError" });
      });
    } finally {
      Object.assign(AbortSignal, { any, timeout });
    }
  });

  /**
   * Un fetch cuyos headers llegan al toque pero el cuerpo (`blob()` o `json()`)
   * tarda hasta que se llama a `deliver`, y rechaza si cortan la señal del pedido.
   */
  function slowBodyFetch() {
    let deliver: (body: unknown) => void = () => {};
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = new Promise<unknown>((resolve, reject) => {
        deliver = resolve;
        init.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("cortado", "AbortError")),
          { once: true },
        );
      });
      return { ok: true, status: 200, blob: () => body, json: () => body };
    });
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, deliver: (body: unknown) => deliver(body) };
  }

  it("synthesize: la descarga del audio no se corta por tiempo", async () => {
    await withFakeClock(async () => {
      const { fetchMock, deliver } = slowBodyFetch();

      const pending = synthesize("Una respuesta larga.");
      await vi.advanceTimersByTimeAsync(VOICE_REQUEST_TIMEOUT_MS * 2);
      const signal = (fetchMock.mock.calls[0]?.[1] as RequestInit).signal;
      expect(signal?.aborted).toBe(false);

      deliver(new Blob(["mp3"], { type: "audio/mpeg" }));
      await expect(pending).resolves.toMatchObject({ size: 3 });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("synthesize: quien llama sí puede cortar la descarga", async () => {
    await withFakeClock(async () => {
      slowBodyFetch();
      const controller = new AbortController();

      const pending = synthesize("Una respuesta larga.", controller.signal).catch(
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(VOICE_REQUEST_TIMEOUT_MS * 2);
      controller.abort();

      expect(await pending).toMatchObject({ name: "AbortError" });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("transcribe: el plazo cubre también el cuerpo de la respuesta", async () => {
    await withFakeClock(async () => {
      slowBodyFetch();

      const pending = transcribe(audio()).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(VOICE_REQUEST_TIMEOUT_MS);

      expect(await pending).toMatchObject({ code: "voice_timeout" });
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("transcribe: un éxito no deja el plazo corriendo", async () => {
    await withFakeClock(async () => {
      const { deliver } = slowBodyFetch();

      const pending = transcribe(audio());
      await vi.advanceTimersByTimeAsync(0);
      deliver({ text: "Hola" });

      await expect(pending).resolves.toBe("Hola");
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe("synthesize", () => {
  it("manda el texto y devuelve el audio entero", async () => {
    const fetchMock = stubFetch(
      new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } }),
    );
    const audio = await synthesize("Listo, agendado.");
    expect(audio.size).toBe(3);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/v1\/voice\/speech$/);
    expect(JSON.parse(init.body as string)).toEqual({ text: "Listo, agendado." });
  });

  it("propaga el error del backend", async () => {
    stubFetch(json({ detail: { code: "speech_too_long", message: "El texto es largo." } }, 422));
    await expect(synthesize("x")).rejects.toMatchObject({ code: "speech_too_long" });
  });
});

describe("speakableText", () => {
  it("saca la sintaxis del markdown y los bloques de código", () => {
    const markdown = [
      "## Tu día",
      "",
      "- **Reunión** a las 10",
      "- Ver [la agenda](https://ynara.app/agenda)",
      "",
      "```js",
      "console.log(1)",
      "```",
      "> Usá `snake_case_var` sin miedo.",
    ].join("\n");
    expect(speakableText(markdown)).toBe(
      "Tu día\nReunión a las 10\nVer la agenda\nUsá snake_case_var sin miedo.",
    );
  });

  it("recorta al tope en el último fin de oración", () => {
    const text = `${"Una oración corta. ".repeat(10)}Otra más.`;
    const out = speakableText(text, 50);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.endsWith(".")).toBe(true);
  });
});
