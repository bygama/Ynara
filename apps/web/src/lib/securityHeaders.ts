export interface SecurityHeader {
  key: string;
  value: string;
}

export interface SecurityHeadersOptions {
  apiUrl?: string;
  isProduction?: boolean;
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

  const scriptSrc = isProd ? "'self' 'unsafe-inline'" : "'self' 'unsafe-inline' 'unsafe-eval'";
  const connectSources = ["'self'"];
  if (apiOrigin) {
    connectSources.push(apiOrigin);
  }
  if (!isProd) {
    connectSources.push("ws:", "wss:");
  }

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // La voz (ADR-029) reproduce el audio de Ynara desde un `blob:` que arma el
    // propio front con la respuesta de `/v1/voice/speech`. Sin esto rige
    // `default-src 'self'` y el navegador bloquea el audio.
    "media-src 'self' blob:",
    `connect-src ${connectSources.join(" ")}`,
  ];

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
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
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
