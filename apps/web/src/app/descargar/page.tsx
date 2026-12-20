import type { Metadata } from "next";
import { DownloadView } from "@/features/install/components/DownloadView";

export const metadata: Metadata = {
  title: "Descargar",
  description: "Instalá Ynara en tu celular: en Android desde Chrome, en iPhone desde Safari.",
};

/** Pública: adonde lleva el QR de la presentación. Sin sesión ni marco de la app. */
export default function DescargarPage() {
  return <DownloadView />;
}
