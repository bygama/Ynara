"use client";

import { Button } from "@/components/kit/Button";
import { useInstallOffer } from "../useInstallOffer";
import { IosInstallSheet } from "./IosInstallSheet";
import "../install.css";

type Props = {
  /** El momento en que tiene sentido ofrecerla: la persona creó su primer recordatorio. */
  moment: boolean;
  /** Se fue (la respondió): para mover el foco a lo que sigue. */
  onClosed?: () => void;
};

/**
 * «Instalar Ynara», ofrecida cuando sirve: justo después del primer recordatorio, que es
 * cuando importa que el aviso llegue. Sale una sola vez; si no corresponde, no dibuja nada.
 */
export function InstallOffer({ moment, onClosed }: Props) {
  const offer = useInstallOffer(moment);
  if (!offer.show) return null;

  return (
    <section className="y-dl-offer" aria-label="Instalar Ynara">
      <div>
        <p className="y-dl-offer-title">
          {offer.ios ? "Agregame al inicio y te aviso a la hora" : "¿Me querés más a mano?"}
        </p>
        <p className="y-dl-offer-text">
          {offer.ios
            ? "En iPhone los avisos solo llegan con Ynara instalada."
            : "Instalá Ynara: queda como una app más, con su ícono."}
        </p>
      </div>
      <div className="y-dl-offer-acts">
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            offer.accept();
            if (!offer.ios) onClosed?.();
          }}
        >
          {offer.ios ? "Ver cómo" : "Instalar"}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          onClick={() => {
            offer.dismiss();
            onClosed?.();
          }}
        >
          Ahora no
        </Button>
      </div>
      <IosInstallSheet
        open={offer.iosHelpOpen}
        onClose={() => {
          offer.closeIosHelp();
          onClosed?.();
        }}
      />
    </section>
  );
}
