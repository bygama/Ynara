/**
 * Cliente HTTP compartido web + mobile (ADR-012). El token y la base URL se
 * inyectan vía `configureApi` para no acoplar el cliente a ningún store ni
 * runtime: la web cablea su token desde su user store, mobile desde el suyo
 * (que lee de SecureStore). Perímetro (reglas #2/#4 de AGENTS): el Bearer
 * SOLO viaja a nuestra API.
 */

type ApiConfig = {
  baseUrl: string;
  getToken: () => string | null;
  /**
   * Renueva la sesión (p. ej. vía `POST /v1/auth/refresh`) y devuelve el nuevo
   * access token, o `null` si la sesión ya no sirve (no hay refresh token o el
   * servidor lo rechazó): ahí el cliente la da por perdida. Una falla pasajera (sin
   * red, 429, 5xx) tiene que rechazar: el pedido falla con ese error y la sesión
   * queda. El cliente deduplica llamadas concurrentes (single-flight).
   */
  refreshSession?: () => Promise<string | null>;
  /**
   * De quién es la sesión de ahora (un id opaco), si la app puede cambiar de cuenta con
   * pedidos en vuelo. Con esto, el pedido de una cuenta no se repite con el token de
   * otra, ni se le entrega su respuesta: falla con `SessionChangedError`.
   */
  getSessionOwner?: () => string | null;
  /**
   * Callback disparado cuando una request autenticada contra nuestra API recibe
   * 401 y no se pudo recuperar la sesión. Cada app limpia sus stores y navega
   * al login/onboarding. `rejected` es el token que no sirvió: si la sesión ya tiene
   * otro, no se perdió (el cliente prueba una vez con ese).
   */
  onUnauthorized?: (rejected?: string | null) => void | Promise<void>;
  /**
   * Un pedido con `changesSession` está por salir (`true`) o volvió con 401 (`false`): ese
   * no cambió nada, y si se repite avisa otra vez. El final lo sabe quien lo pidió.
   */
  onSessionChange?: (sending: boolean) => void;
  /**
   * Transporte HTTP. Default: el `fetch` global, resuelto en cada llamada (no la
   * referencia capturada) para que un parche posterior —MSW sobre el fetch global
   * en web— tome efecto. Inyectable para mock-first sin tocar los hooks: mobile
   * cablea un mock-fetch del dominio "Hoy" cuando `EXPO_PUBLIC_ENABLE_MOCKS` está
   * prendido y delega el resto (auth incluido) al fetch real. Core siempre pasa
   * una URL string ya resuelta.
   */
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
};

let config: ApiConfig = {
  baseUrl: "http://localhost:8080",
  getToken: () => null,
  fetchImpl: (input, init) => fetch(input, init),
};

let inflightRefresh: { owner: string | null; result: Promise<string | null> } | null = null;

/** Cablea base URL y token provider. Cada app lo llama una vez al cargar. */
export function configureApi(next: Partial<ApiConfig>): void {
  config = { ...config, ...next };
}

/**
 * La cuenta cambió con el pedido en vuelo: se canceló, sin repetirlo ni tocar la sesión
 * nueva. No es una falla para mostrar: quien lo pidió ya no está.
 */
export class SessionChangedError extends Error {
  constructor() {
    super("la sesión cambió de cuenta");
    this.name = "SessionChangedError";
  }
}

const sessionOwner = (): string | null => config.getSessionOwner?.() ?? null;

function assertOwner(owner: string | null): void {
  if (sessionOwner() !== owner) throw new SessionChangedError();
}

/**
 * Renueva la sesión con deduplicación single-flight: varias requests que caen en 401 al
 * mismo tiempo comparten una única rotación de refresh token, y su resultado. `null` es
 * una sesión rechazada; una falla pasajera rechaza con su error, y ahí no hay que cerrar
 * nada. Si en el medio cambió la cuenta, `SessionChangedError`.
 */
export function tryRefreshSession(): Promise<string | null> {
  if (!config.refreshSession) return Promise.resolve(null);
  const owner = sessionOwner();
  // La renovación en curso de otra cuenta no le sirve a esta.
  if (inflightRefresh?.owner === owner) return inflightRefresh.result;
  const mine = {
    owner,
    result: Promise.resolve()
      .then(() => config.refreshSession?.() ?? null)
      .finally(() => {
        if (inflightRefresh === mine) inflightRefresh = null;
        // También si falló: con otra cuenta adentro, ese error ya no es de nadie.
        assertOwner(owner);
      }),
  };
  inflightRefresh = mine;
  return mine.result;
}

/**
 * Notifica a la app que la sesión ya no es válida (p. ej. 401 en streaming). Con el token
 * rechazado, la app puede ver si la sesión ya tiene otro y no cerrarla.
 */
export async function notifyUnauthorized(rejected?: string | null): Promise<void> {
  await config.onUnauthorized?.(rejected);
}

/** Base URL configurada. Útil para el cliente de streaming (SSE). */
export function getBaseUrl(): string {
  return config.baseUrl;
}

function isApiOrigin(url: string): boolean {
  try {
    return new URL(url).origin === new URL(config.baseUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Adjunta `Authorization: Bearer <token>` a `headers` si hay sesión y el
 * `url` apunta a NUESTRA API (perímetro reglas #2/#4: el token nunca viaja a
 * un host ajeno). SSR-safe: si `getToken` devuelve null, es no-op.
 *
 * Se exporta para que el cliente de streaming arme el mismo header con
 * `fetch` crudo sin reimplementar el guard de perímetro.
 */
export function applyAuthHeader(headers: Headers, url: string): void {
  if (headers.has("Authorization")) return;
  if (!isApiOrigin(url)) return;
  const token = config.getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  /**
   * Headers de la respuesta que falló, o `null` si quien lanzó el error no los
   * tenía. Ojo cross-origin: el browser solo deja leer los headers
   * CORS-safelisted y los que el backend lista en `Access-Control-Expose-Headers`.
   */
  readonly headers: Headers | null;

  constructor(status: number, body: unknown, message?: string, headers?: Headers) {
    super(message ?? `API error ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.headers = headers ?? null;
  }
}

/**
 * Segundos de espera de un header `Retry-After` (RFC 9110: entero de segundos o
 * fecha HTTP). `null` si falta, no se entiende o ya pasó: el caller muestra un
 * mensaje sin plazo en vez de inventar uno.
 */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return seconds > 0 ? seconds : null;
  }
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  const seconds = Math.ceil((at - now) / 1000);
  return seconds > 0 ? seconds : null;
}

type FetchInit = Omit<RequestInit, "body"> & {
  /** El body se serializa a JSON automáticamente. */
  body?: unknown;
  /**
   * Por default todo request adjunta `Authorization: Bearer <token>` si hay
   * sesión. Los endpoints públicos (login/register) pueden pasar `skipAuth`
   * para no mandarlo (igual sería no-op sin token, pero deja la intención
   * explícita).
   */
  skipAuth?: boolean;
  /**
   * Corta las sesiones y devuelve tokens nuevos. La respuesta buena se entrega aunque haya
   * cambiado la cuenta: quien los pidió los tiene que revocar. Tiene un plazo: mientras
   * está en camino, los demás pedidos con 401 lo esperan.
   */
  changesSession?: boolean;
  /**
   * Hasta cuándo se espera el pedido entero, con la renovación de la sesión y el cuerpo. Al
   * vencer falla con un `TypeError`, como `fetch` sin red: no se sabe si llegó. Sin esto no
   * hay plazo; con una `signal` propia, manda esa.
   */
  timeoutMs?: number;
  /**
   * Mandarlo dos veces da lo mismo que una: si se corta la conexión, se repite una vez
   * solo. Nunca en un alta, ni si el primero pudo llegar y el segundo haría otra cosa.
   * Un `DELETE` repetido puede dar 404: quien lo pide lo tiene que contar como borrado.
   * Quien lo pide cuida el orden: si en el medio pudo salir otro cambio de lo mismo, el
   * segundo lo pisaría. Con una función, se mira justo antes de repetir.
   */
  repeatable?: boolean | (() => boolean);
};

const SESSION_CHANGE_TIMEOUT_MS = 30_000;
/** Un respiro antes de repetir: la conexión cortada ya se descartó. */
const REPEAT_DELAY_MS = 400;
/** Pasado esto ya no se repite: al despertar un teléfono, mandaría un cambio viejo. */
const REPEAT_WITHIN_MS = 10_000;

/** El pedido entero con plazo (`timeoutMs`). `onTimeout` corre al vencer, antes de fallar. */
function withDeadline<T>(
  send: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  const control = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new TypeError("el pedido no tuvo respuesta"));
      control.abort();
    }, timeoutMs);
    send(control.signal)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

/**
 * Manda el pedido y, si se corta la conexión (`fetch` falla con un `TypeError`), lo repite
 * una vez. Una respuesta que se puede leer, aunque sea un error, no se repite; en la web, un
 * 502 del proxy viene sin CORS y también es un `TypeError`. `canRepeat` corre justo antes del
 * segundo: si da `false`, vale la primera falla.
 */
async function sendTwice(
  send: () => Promise<Response>,
  signal: AbortSignal | null | undefined,
  canRepeat: () => boolean,
): Promise<Response> {
  const sentAt = Date.now();
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof TypeError) || signal?.aborted) throw error;
    await new Promise((go) => setTimeout(go, REPEAT_DELAY_MS));
    // En la espera venció el plazo o lo cancelaron.
    if (signal?.aborted || Date.now() - sentAt > REPEAT_WITHIN_MS || !canRepeat()) throw error;
    return send();
  }
}

const bearerOf = (headers: Headers): string | null =>
  headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;

async function request<T>(
  path: string,
  init: FetchInit = {},
  retry?: { token: string; owner: string | null; last?: boolean },
): Promise<T> {
  const timeoutMs = init.changesSession ? SESSION_CHANGE_TIMEOUT_MS : init.timeoutMs;
  if (timeoutMs !== undefined && !init.signal) {
    return withDeadline(
      (signal) => request<T>(path, { ...init, signal }, retry),
      timeoutMs,
      init.changesSession ? () => config.onSessionChange?.(false) : undefined,
    );
  }
  // De quién es el pedido: se mira al armarlo, no al repetirlo.
  const owner = retry ? retry.owner : sessionOwner();
  const url = path.startsWith("http") ? path : `${config.baseUrl}${path}`;
  const headers = new Headers(init.headers);
  const hadExplicitAuth = headers.has("Authorization");
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  // Inyección de auth: el header se arma una sola vez en `applyAuthHeader`
  // (compartido con el cliente de streaming). Perímetro (reglas #2/#4): el
  // Bearer SOLO viaja a nuestra API. `skipAuth` lo omite explícitamente en
  // endpoints públicos (login/register).
  if (!init.skipAuth) {
    if (retry && isApiOrigin(url)) {
      headers.set("Authorization", `Bearer ${retry.token}`);
    } else {
      applyAuthHeader(headers, url);
    }
  }

  const ownSession = !init.skipAuth && !hadExplicitAuth && isApiOrigin(url);
  // Venció mientras se renovaba la sesión: ya no sale ni vuelve a avisar.
  if (timeoutMs !== undefined && init.signal?.aborted) throw init.signal.reason;
  if (init.changesSession) config.onSessionChange?.(true);
  const { repeatable, ...rest } = init;
  const { fetchImpl } = config;
  const send = () =>
    fetchImpl(url, {
      ...rest,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  const response = repeatable
    ? await sendTwice(send, init.signal, () => {
        if (ownSession) assertOwner(owner);
        return repeatable === true || repeatable();
      })
    : await send();

  if (response.status === 401 && ownSession) {
    if (init.changesSession) config.onSessionChange?.(false);
    assertOwner(owner);
    if (!retry) {
      const token = await tryRefreshSession();
      if (token) return request<T>(path, init, { token, owner });
    }
    const rejected = bearerOf(headers);
    await config.onUnauthorized?.(rejected);
    // Si la cerró, ya no hay dueño y el pedido falla con su 401.
    if (sessionOwner() !== null) assertOwner(owner);
    const token = config.getToken();
    if (token && token !== rejected && !retry?.last) {
      return request<T>(path, init, { token, owner, last: true });
    }
  }

  const isJson = response.headers.get("Content-Type")?.toLowerCase().includes("application/json");
  const payload = isJson ? await response.json() : await response.text();

  // Después de leer el cuerpo: la cuenta también puede cambiar mientras llega.
  if (ownSession && response.status !== 401 && !(init.changesSession && response.ok)) {
    assertOwner(owner);
  }

  if (!response.ok) {
    throw new ApiError(response.status, payload, undefined, response.headers);
  }
  return payload as T;
}

export const api = {
  get: <T>(path: string, init?: Omit<FetchInit, "body" | "method">) =>
    request<T>(path, { ...init, method: "GET" }),
  post: <T>(path: string, body?: unknown, init?: Omit<FetchInit, "body" | "method">) =>
    request<T>(path, { ...init, method: "POST", body }),
  put: <T>(path: string, body?: unknown, init?: Omit<FetchInit, "body" | "method">) =>
    request<T>(path, { ...init, method: "PUT", body }),
  patch: <T>(path: string, body?: unknown, init?: Omit<FetchInit, "body" | "method">) =>
    request<T>(path, { ...init, method: "PATCH", body }),
  // El body va en `init` (no posicional) para no romper a los callers que ya pasan
  // `init`: casi todos los DELETE no llevan cuerpo; el de la cuenta sí (la contraseña).
  delete: <T>(path: string, init?: Omit<FetchInit, "method">) =>
    request<T>(path, { ...init, method: "DELETE" }),
};
