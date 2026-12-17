import { HttpResponse, http } from "msw";
import { billingMockSeed } from "@/features/billing/mocks";
import { env } from "@/lib/env";

/**
 * Handlers MSW de la voz (`/v1/voice/*`, ADR-029), espejo del contrato real
 * (`apps/backend/app/api/v1/voice.py`): body crudo con un `Content-Type` de
 * la allowlist para el STT y `{ text }` para el TTS.
 *
 * El texto transcripto es el mismo del Fake del backend. El audio, a
 * diferencia del Fake del backend (bytes que no se pueden reproducir), es un
 * tono corto de verdad, así el modo voz se puede probar entero sin backend.
 */

const apiUrl = (path: string) => `${env.NEXT_PUBLIC_API_URL}${path}`;

const ACCEPTED = new Set([
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
]);

export const MOCK_TRANSCRIPT = "Hola Ynara, ¿qué tengo para hoy?";

/** Un tono de 440 Hz y 0,6 s en WAV PCM de 16 bits. */
function toneWav(): ArrayBuffer {
  const rate = 16000;
  const samples = Math.round(rate * 0.6);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / 400, (samples - i) / 400);
    view.setInt16(44 + i * 2, Math.sin((2 * Math.PI * 440 * i) / rate) * 6000 * fade, true);
  }
  return buffer;
}

const voiceError = (status: number, code: string, message: string) =>
  HttpResponse.json({ detail: { code, message } }, { status });

export const voiceHandlers = [
  http.post(apiUrl("/v1/voice/transcriptions"), async ({ request }) => {
    const type = (request.headers.get("content-type") ?? "").split(";", 1)[0]?.trim() ?? "";
    if (!ACCEPTED.has(type)) {
      return voiceError(415, "unsupported_media_type", "Ese formato de audio no está soportado.");
    }
    // El tope de hoy, sembrado (`ynara.billing.mock` → `voiceLimit`).
    if (billingMockSeed().voiceLimit) {
      return voiceError(
        429,
        "voice_quota_exceeded",
        "Llegaste al límite de voz de hoy. Podés seguir escribiendo.",
      );
    }
    const audio = await request.arrayBuffer();
    if (audio.byteLength === 0) {
      return voiceError(422, "audio_empty", "El audio llegó vacío.");
    }
    return HttpResponse.json({ text: MOCK_TRANSCRIPT });
  }),

  http.post(apiUrl("/v1/voice/speech"), async ({ request }) => {
    const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) {
      return HttpResponse.json({ detail: [{ msg: "texto vacío" }] }, { status: 422 });
    }
    return new HttpResponse(toneWav(), {
      headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" },
    });
  }),
];
