"use client";

import { Sheet } from "@/components/ui/Sheet";

type Props = {
  open: boolean;
  onClose: () => void;
};

/**
 * En iPhone y iPad no hay un botón que instale: se hace a mano desde Compartir. Esta
 * hoja dice los pasos con los nombres que muestra el teléfono en español.
 */
export function IosInstallSheet({ open, onClose }: Props) {
  return (
    <Sheet open={open} onClose={onClose} title="Instalar Ynara">
      <IosInstallSteps />
    </Sheet>
  );
}

/**
 * Los pasos de iPhone, solos: la hoja de arriba y la página `/descargar` los
 * muestran igual.
 */
export function IosInstallSteps() {
  return (
    <>
      <ol className="text-body flex list-decimal flex-col gap-2 pl-4 text-[var(--color-ink)] marker:text-[var(--color-ink-soft)]">
        <li>
          Tocá <ShareGlyph /> Compartir. Si no está a la vista, está dentro de{" "}
          {/* Los puntos son un dibujo: al lector de pantalla se le dice con palabras. */}
          <span aria-hidden="true">•••</span>
          <span className="sr-only">los tres puntos</span>.
        </li>
        <li>Elegí «Agregar a Inicio».</li>
        <li>Tocá «Agregar».</li>
      </ol>
      {/* Los navegadores que abren otras apps (WhatsApp, Instagram) no traen esa opción. */}
      <p className="text-body-sm mt-4 text-[var(--color-ink-soft)]">
        Si no aparece «Agregar a Inicio», abrí esta página en Safari.
      </p>
    </>
  );
}

/** El dibujo del botón Compartir de iPhone, para reconocerlo de un vistazo. */
function ShareGlyph() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="inline-block align-[-4px]"
    >
      <path d="M12 15V3.5M8 7l4-4 4 4M8.5 10.5h-1A1.5 1.5 0 0 0 6 12v7a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 18 19v-7a1.5 1.5 0 0 0-1.5-1.5h-1" />
    </svg>
  );
}
