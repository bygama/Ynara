import { Icon } from "@ynara/ui";

type Props = {
  onOpen: () => void;
};

/**
 * Invitación a cerrar el día con Ynara (wireframe 06): tarjeta a todo el ancho
 * que abre el sheet del cierre (Fase E4). Sin rótulo chico adelante: el botón se
 * llama por lo que hace.
 */
export function RecapCta({ onOpen }: Props) {
  return (
    <button
      type="button"
      onClick={onOpen}
      // Azul plano de marca (alineado a Button primary) en lugar de bg-ink
      // oscuro. El CTA del recap es accion del día — corresponde al color
      // de la marca, no a una superficie nocturna.
      className="group flex w-full items-center gap-4 rounded-[var(--radius-lg)] bg-[var(--color-blue-flat)] p-4 text-left shadow-soft transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:bg-[var(--color-blue-flat-hover)]"
    >
      <span className="text-body min-w-0 flex-1 font-semibold text-[var(--color-on-dark)]">
        Cerrá el día con Ynara
      </span>
      <span
        aria-hidden
        className="shrink-0 text-[var(--color-on-dark)] opacity-80 transition-opacity duration-[var(--duration-fast)] group-hover:opacity-100"
      >
        <Icon name="chevron" size={20} className="-rotate-90" />
      </span>
    </button>
  );
}
