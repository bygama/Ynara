/**
 * La clave pública VAPID viaja en base64url sin relleno; `pushManager.subscribe`
 * la quiere en bytes. Tolera relleno y el alfabeto estándar (`+`, `/`) por las dudas.
 * Un texto que no es base64 tira `RangeError`.
 */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(normalized) || normalized.length % 4 === 1) {
    throw new RangeError("La clave no es base64url");
  }
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Si dos claves son la misma, byte a byte (`applicationServerKey` llega como `ArrayBuffer`). */
export function sameBytes(
  a: ArrayBuffer | ArrayBufferView | null | undefined,
  b: ArrayBuffer | ArrayBufferView | null | undefined,
): boolean {
  if (!a || !b) return false;
  const x = toBytes(a);
  const y = toBytes(b);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

function toBytes(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}
