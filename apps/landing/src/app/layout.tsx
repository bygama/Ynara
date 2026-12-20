import type { Metadata, Viewport } from "next";
import SmoothScroll from "@/components/SmoothScroll";
import { SiteNav } from "@/components/site/SiteNav";
import { site } from "@/content/ynara";
import { fontBody, fontDisplay } from "./fonts";
import "./globals.css";

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      name: "Ynara",
      url: `https://${site.domain}`,
      logo: `https://${site.domain}/logo.svg`,
      description: site.description,
      foundingDate: "2026-01-01",
      areaServed: "AR",
    },
    {
      "@type": "SoftwareApplication",
      name: "Ynara",
      url: `https://${site.domain}`,
      image: `https://${site.domain}/compartir.jpg`,
      applicationCategory: "ProductivityApplication",
      operatingSystem: "Web",
      description: site.description,
      inLanguage: "es-AR",
      author: { "@type": "Organization", name: "Ynara" },
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "ARS",
        availability: "https://schema.org/InStock",
      },
    },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(`https://${site.domain}`),
  title: {
    default: "Ynara · Tu asistente personal con memoria",
    template: "%s · Ynara",
  },
  description: site.description,
  applicationName: "Ynara",
  alternates: { canonical: "/" },
  robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
  keywords: ["Ynara", "asistente personal", "IA", "memoria", "productividad", "bienestar"],
  authors: [{ name: "Ynara" }],
  openGraph: {
    type: "website",
    locale: "es_AR",
    url: `https://${site.domain}`,
    siteName: "Ynara",
    title: "Ynara · Tu asistente personal con memoria",
    description: site.description,
    images: [
      {
        // La portada, sacada de la página misma.
        url: "/compartir.jpg",
        width: 1200,
        height: 630,
        alt: "Papeles sueltos a la izquierda, el celular con el día ordenado y la frase «Entra el lío. Sale tu día.»",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Ynara · Tu asistente personal con memoria",
    description: site.description,
    images: ["/compartir.jpg"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0a0c12",
  colorScheme: "dark",
};

/** Anota si la persona ya se movió antes de que cargue el resto: `SmoothScroll` no la corre de lugar. */
const noteTouch = `for(const n of ["wheel","pointerdown","touchstart","keydown"])addEventListener(n,()=>{window.__moved=true},{passive:true,once:true})`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es-AR" className={`${fontDisplay.variable} ${fontBody.variable}`}>
      <body>
        <script
          type="application/ld+json"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD estático y controlado
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: texto fijo
          dangerouslySetInnerHTML={{ __html: noteTouch }}
        />
        <a
          href="#top"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[110] focus:rounded-[var(--r-md)] focus:bg-blue focus:px-4 focus:py-2 focus:text-white"
        >
          Saltar al contenido
        </a>
        <SmoothScroll />
        <SiteNav />
        <main id="top" tabIndex={-1} className="outline-none">
          {children}
        </main>
      </body>
    </html>
  );
}
