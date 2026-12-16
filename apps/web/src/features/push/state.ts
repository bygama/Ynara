import { base64UrlToBytes, sameBytes } from "./base64url";

/** Si este navegador puede recibir avisos. */
export type PushSupport =
  /** Service worker, `PushManager` y `Notification`: todo está. */
  | "supported"
  /** Falta algo: el navegador no puede. */
  | "unsupported"
  /** iPhone o iPad en una pestaña de Safari: hace falta agregar Ynara a la pantalla de inicio. */
  | "ios-install";

/** Lo que dice el navegador de este dispositivo, leído en el momento (nunca guardado). */
export type DeviceSnapshot = {
  support: PushSupport;
  /** `Notification.permission`; `null` sin soporte. */
  permission: NotificationPermission | null;
  /** El endpoint de la suscripción del service worker de Ynara, o `null`. */
  endpoint: string | null;
  /** La clave pública con la que se suscribió, para notar que el servidor la cambió. */
  serverKey: ArrayBuffer | null;
};

/** Lo que muestra la sección «Avisos», uno a la vez. */
export type PushState =
  | "loading"
  | "error"
  | "unsupported"
  | "ios-install"
  | "unavailable"
  | "denied"
  | "off"
  | "on";

type Query<T> = { data: T | undefined; isError: boolean };

/**
 * Del dispositivo y de la config del servidor, el estado que se ve. El orden importa:
 * lo que el navegador no puede va antes que lo del servidor (sin soporte no se pide la
 * config), y una suscripción hecha con otra clave cuenta como apagada (hay que volver
 * a suscribir).
 */
export function resolvePushState(
  device: Query<DeviceSnapshot>,
  config: Query<{ public_key: string | null }>,
): PushState {
  if (device.isError) return "error";
  const d = device.data;
  if (!d) return "loading";
  if (d.support === "unsupported") return "unsupported";
  if (d.support === "ios-install") return "ios-install";
  if (config.isError) return "error";
  if (!config.data) return "loading";
  const key = config.data.public_key;
  if (key === null) return "unavailable";
  if (d.permission === "denied") return "denied";
  if (d.endpoint && d.permission === "granted" && keyMatches(d.serverKey, key)) return "on";
  return "off";
}

/** Sin la clave guardada (algunos navegadores no la exponen) se da por buena. */
function keyMatches(stored: ArrayBuffer | null, publicKey: string): boolean {
  if (!stored) return true;
  try {
    return sameBytes(stored, base64UrlToBytes(publicKey));
  } catch {
    return false;
  }
}
