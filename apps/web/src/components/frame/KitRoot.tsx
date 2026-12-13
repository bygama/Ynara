"use client";

import type { ReactNode } from "react";
import { ToastProvider } from "@/components/kit/ToastStack";
import { FEATURES } from "@/lib/features";

/**
 * El diseño nuevo fuera del marco (la bienvenida y el onboarding, que viven
 * afuera de `(app)`): el lienzo, la tipografía, el grano y los avisos del kit
 * (`useToast`). Con el interruptor apagado devuelve los hijos tal cual, sin un
 * nodo de más.
 */
export function KitRoot({ children }: { children: ReactNode }) {
  if (!FEATURES.newDesign) return <>{children}</>;
  return (
    <ToastProvider>
      <div className="y-kit-root">{children}</div>
    </ToastProvider>
  );
}
