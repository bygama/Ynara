import type { NextConfig } from "next";

function buildAdminSecurityHeaders() {
  const isProd = process.env.NODE_ENV === "production";
  const rawApiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
  let apiOrigin: string | null = null;
  try {
    const parsed = new URL(rawApiUrl.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      apiOrigin = parsed.origin;
    }
  } catch {
    apiOrigin = null;
  }

  // Google Identity Services (ADR-032 D7), solo con client id: igual que la web, la CSP
  // suma únicamente los orígenes del botón. Se lee en `next build`.
  const google = Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim());

  const connectSources = ["'self'"];
  if (google) connectSources.push("https://accounts.google.com/gsi/");
  if (apiOrigin) connectSources.push(apiOrigin);
  if (!isProd) connectSources.push("ws:", "wss:");

  const scriptSources = isProd
    ? ["'self'", "'unsafe-inline'"]
    : ["'self'", "'unsafe-inline'", "'unsafe-eval'"];
  const styleSources = ["'self'", "'unsafe-inline'"];
  if (google) {
    scriptSources.push("https://accounts.google.com/gsi/client");
    styleSources.push("https://accounts.google.com/gsi/style");
  }
  const cspDirectives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src ${styleSources.join(" ")}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
  ];
  // El botón vive en un iframe de accounts.google.com; sin `frame-src` rige `default-src`.
  if (google) cspDirectives.push("frame-src 'self' https://accounts.google.com/gsi/");
  if (isProd) cspDirectives.push("upgrade-insecure-requests");

  const headers = [
    { key: "Content-Security-Policy", value: cspDirectives.join("; ") },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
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

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // TODO: configurar imágenes externas cuando sepamos qué dominios
  // (R2, avatars, etc.) van a aparecer.
  images: {
    remotePatterns: [],
  },
  // Las direcciones de antes de las cinco secciones: que un marcador viejo no se rompa.
  async redirects() {
    return Object.entries({
      "/usuarios": "/personas",
      "/modos": "/personas/modos",
      "/invitaciones": "/personas/invitaciones",
      "/consumo": "/gasto",
      "/moat": "/memoria",
      "/audit": "/sistema/registro",
      "/playground": "/sistema/probar",
    }).map(([source, destination]) => ({ source, destination, permanent: false }));
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: buildAdminSecurityHeaders(),
      },
    ];
  },
  // Next 16.5 escribe reglas propias en AGENTS.md en cada `next dev`; el contexto
  // de los agentes lo mantenemos nosotros.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // TODO: revisar flags experimentales de Next 16 que nos sirvan.
  },
};

export default nextConfig;
