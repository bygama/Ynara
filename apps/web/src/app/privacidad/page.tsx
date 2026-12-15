import type { Metadata } from "next";
import { PrivacyPolicy } from "@/features/legal/PrivacyPolicy";

export const metadata: Metadata = {
  title: "Política de privacidad",
  description:
    "Qué datos guarda Ynara, para qué los usa, con quién los comparte y cómo los controlás.",
};

/** Pública y estática: sin sesión ni marco de la app (Google la pide para el cliente OAuth). */
export default function PrivacidadPage() {
  return <PrivacyPolicy />;
}
