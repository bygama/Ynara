import { Redirect } from "expo-router";
import { ForgotPasswordScreen } from "@/features/auth/ForgotPasswordScreen";
import { FEATURES } from "@/lib/features";

export default function ForgotPasswordRoute() {
  // La pantalla es una maqueta (no manda nada). expo-router registra todo
  // src/app, así que sin su flag la ruta vuelve a la bienvenida.
  if (!FEATURES.passwordRecovery) return <Redirect href="/welcome" />;
  return <ForgotPasswordScreen />;
}
