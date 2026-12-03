import { DeleteAccountScreen } from "@/features/profile/DeleteAccountScreen";

// Ruta `/borrar-cuenta`: borrado de la cuenta. Se llega desde la sección Cuenta de Tú.
// Vive en el stack raíz (no en el tab) → abre a pantalla completa, sin el tab bar.
export default function DeleteAccountRoute() {
  return <DeleteAccountScreen />;
}
