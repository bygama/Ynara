"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { YnaraMarkThemed } from "@/components/ui/YnaraMarkThemed";
import { useInstallStore } from "../installStore";
import { useInstall } from "../useInstall";
import { IosInstallSteps } from "./IosInstallSheet";
import "../install.css";

/**
 * `/descargar`: adonde lleva el QR de la presentación. Sin sesión ni marco.
 * Ynara no está en las tiendas: se instala desde el navegador.
 * - Android (Chrome y parecidos): un botón que abre el cartel del navegador e
 *   instala la app con su ícono.
 * - iPhone: los pasos de Safari a mano (no hay botón que instale).
 * - Ya instalada, o en la computadora: abrirla, o usarla en el navegador.
 */
export function DownloadView() {
  const install = useInstall();
  const installed = useInstallStore((s) => s.installed);

  return (
    <main id="main" className="y-dl">
      <div className="y-dl-card">
        <YnaraMarkThemed size={64} title="Ynara" />
        <h1 className="y-dl-title">Llevate Ynara</h1>

        {install.mode === "prompt" && (
          <>
            <p className="y-dl-lead">
              Instalala en tu celular: queda con su ícono, como cualquier app.
            </p>
            <Button fullWidth onClick={install.start}>
              Instalar Ynara
            </Button>
          </>
        )}

        {install.mode === "ios" && (
          <>
            <p className="y-dl-lead">En iPhone se instala desde Safari, en tres pasos:</p>
            <div className="y-dl-steps">
              <IosInstallSteps />
            </div>
          </>
        )}

        {install.mode === "none" && (
          <p className="y-dl-lead">
            {installed
              ? "Ya la tenés instalada."
              : "Abrí esta página en el celular para instalarla. En Android, desde Chrome; en iPhone, desde Safari."}
          </p>
        )}

        <Link href="/" className="y-dl-open">
          {install.mode === "none" ? "Abrir Ynara" : "O usala en el navegador"}
        </Link>
      </div>
    </main>
  );
}
