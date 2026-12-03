export interface SecurityHeader {
  key: string;
  value: string;
}

export interface SecurityHeadersOptions {
  apiUrl?: string;
  isProduction?: boolean;
  /**
   * Client ID de Google (`NEXT_PUBLIC_GOOGLE_CLIENT_ID`). Si está, la CSP suma los orígenes
   * de Google Identity Services, y solo esos (ADR-032 D7). Sin él, la CSP queda igual.
   */
  googleClientId?: string;
}

/** Orígenes que pide Google Identity Services para el botón (ADR-032 D7). */
const GOOGLE_GSI = {
  script: "https://accounts.google.com/gsi/client",
  style: "https://accounts.google.com/gsi/style",
  frame: "https://accounts.google.com/gsi/",
  connect: "https://accounts.google.com/gsi/",
} as const;

function hasGoogleClientId(options: SecurityHeadersOptions): boolean {
  return Boolean(options.googleClientId?.trim());
}

function resolveOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(options: SecurityHeadersOptions = {}): string {
  const isProd = options.isProduction ?? process.env.NODE_ENV === "production";
  const apiOrigin = resolveOrigin(options.apiUrl);
  const google = hasGoogleClientId(options);

  const scriptSources = isProd
    ? ["'self'", "'unsafe-inline'"]
    : ["'self'", "'unsafe-inline'", "'unsafe-eval'"];
  const styleSources = ["'self'", "'unsafe-inline'"];
  const connectSources = ["'self'"];
  if (apiOrigin) {
    connectSources.push(apiOrigin);
  }
  if (!isProd) {
    connectSources.push("ws:", "wss:");
  }
  if (google) {
    scriptSources.push(GOOGLE_GSI.script);
    styleSources.push(GOOGLE_GSI.style);
    connectSources.push(GOOGLE_GSI.connect);
  }

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src ${styleSources.join(" ")}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // La voz (ADR-029) reproduce el audio de Ynara desde un `blob:` que arma el
    // propio front con la respuesta de `/v1/voice/speech`. Sin esto rige
    // `default-src 'self'` y el navegador bloquea el audio.
    "media-src 'self' blob:",
    `connect-src ${connectSources.join(" ")}`,
  ];

  // El botón de Google vive en un iframe de accounts.google.com. Sin `frame-src` rige
  // `default-src 'self'`, así que la directiva nueva repite `'self'` para no perderlo.
  if (google) {
    directives.push(`frame-src 'self' ${GOOGLE_GSI.frame}`);
  }

  if (isProd) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

export function buildSecurityHeaders(options: SecurityHeadersOptions = {}): SecurityHeader[] {
  const isProd = options.isProduction ?? process.env.NODE_ENV === "production";

  const headers: SecurityHeader[] = [
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy({ ...options, isProduction: isProd }),
    },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Google pide `no-referrer-when-downgrade` para probar su botón en http://localhost;
    // en producción (https) alcanza con `strict-origin-when-cross-origin`.
    {
      key: "Referrer-Policy",
      value:
        !isProd && hasGoogleClientId(options)
          ? "no-referrer-when-downgrade"
          : "strict-origin-when-cross-origin",
    },
    // El micrófono solo para el propio origen (modo voz del chat, ADR-029):
    // `microphone=()` lo bloqueaba también para nosotros. Ningún iframe lo hereda.
    { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ];

  if (isProd) {
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains; preload",
    });
  }

  return headers;
}
