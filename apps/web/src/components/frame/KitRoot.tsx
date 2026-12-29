"use client";

import type { ReactNode } from "react";
import { Banner } from "@/components/kit/Banner";
import { ToastProvider } from "@/components/kit/ToastStack";
import { useOnline } from "@/hooks/useOnline";
import { FEATURES } from "@/lib/features";
import "./frame.css";

/**
 * El diseño nuevo fuera del marco (la bienvenida y el onboarding, que viven
 * afuera de `(app)`): el lienzo, la tipografía, el grano y los avisos del kit
 * (`useToast`), y el aviso de «sin conexión». Con el interruptor apagado devuelve los
 * hijos tal cual, sin un nodo de más.
 */
export function KitRoot({ children }: { children: ReactNode }) {
  const online = useOnline();
  if (!FEATURES.newDesign) return <>{children}</>;
  return (
    <ToastProvider>
      <div className="y-kit-root">
        <Banner
          className="y-offline"
          items={[
            !online && { id: "offline", text: "Sin conexión. Para seguir necesito internet." },
          ]}
        />
        {children}
      </div>
    </ToastProvider>
  );
}
