import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AboutYou } from "@/features/onboarding/components/AboutYou";
import { FEATURES } from "@/lib/features";

export const metadata: Metadata = { title: "Contame de vos" };

/** Lo que la bienvenida corta no pregunta: cómo viene tu día y a qué te dedicás. En
 * el diseño de siempre lo pregunta la bienvenida. */
export default function ContamePage() {
  if (!FEATURES.newDesign) redirect("/tu");
  return <AboutYou />;
}
