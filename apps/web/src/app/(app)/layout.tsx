"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { FrameShell } from "@/components/frame/FrameShell";
import { FrameSkeleton } from "@/components/frame/FrameSkeleton";
import { useSyncTimeZone } from "@/features/profile/useSyncTimeZone";
import { useRegisterPushWorker } from "@/features/push/usePush";
import { clearEntryPath, saveEntryPath } from "@/lib/entryPath";
import { FEATURES } from "@/lib/features";
import { useUserStore } from "@/stores/user";

// Suscripción a la rehidratación del store de usuario vía useSyncExternalStore:
// el snapshot inicial sale directo (sin effect de mount → sin render extra
// vacío), y el server siempre reporta "no hidratado" (SSR no tiene localStorage).
const subscribeHydration = (onChange: () => void) =>
  useUserStore.persist.onFinishHydration(onChange);
const getHydratedSnapshot = () => useUserStore.persist.hasHydrated();
const getHydratedServerSnapshot = () => false;

/** Lo que se ve mientras valida la sesión con el diseño de siempre. */
function LegacyLoading() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--color-bg)]">
      <p className="text-body text-[var(--color-ink-soft)]">Cargando…</p>
    </div>
  );
}

// La cáscara de siempre baja solo si el interruptor está apagado: con el diseño
// nuevo no entra en el JS de primera carga. El flag no es un literal de compilación
// (pasa por zod), así que sin `dynamic` las dos ramas irían juntas en el bundle.
const AppShell = dynamic(() => import("@/components/AppShell").then((m) => m.AppShell), {
  loading: LegacyLoading,
});

/**
 * Layout del route group `(app)`: envuelve todas las vistas autenticadas
 * (Hoy, Chat, Agenda, Tú, …) con el app shell y centraliza el guard de
 * onboarding (build-plan §3.1).
 *
 * Un user sin onboarding completo que entra a cualquier ruta del grupo cae
 * a `/onboarding`. El check corre en cliente (el flag vive en localStorage
 * vía zustand persist, el server no lo conoce) y gatea el render hasta
 * validar, para no flashear el shell antes del redirect — mismo patrón que
 * el ex-`ChatRoute`.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const onboardingCompleted = useUserStore((s) => s.onboardingCompleted);
  const token = useUserStore((s) => s.token);
  // El service worker de los avisos (nunca con mocks: ver `useRegisterPushWorker`).
  useRegisterPushWorker(token !== null);

  // Esperar a que zustand REHIDRATE desde localStorage antes de evaluar el guard.
  // En un reload DURO el store arranca en initialState (`onboardingCompleted=false`)
  // y la persistencia rehidrata async; sin esperarla, el guard redirige a
  // `/onboarding` por error a un user que SÍ está onboardeado (race de hidratación,
  // mismo que afectaba al token en `lib/api.ts`). `hasHydrated()` cubre el caso ya
  // hidratado (nav cliente); `onFinishHydration` el reload en frío. Leído vía
  // useSyncExternalStore: valor inicial directo (sin render vacío de arranque) y
  // SSR-safe (snapshot de server = no hidratado).
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    getHydratedSnapshot,
    getHydratedServerSnapshot,
  );

  // `allowed` (render del shell) se DERIVA del estado, no se guarda como state
  // encadenado: evita el render extra entre commits. Exige sesión activa (`token`)
  // además de onboarding completo y tapa el shell hasta validar.
  const allowed = hydrated && onboardingCompleted && token !== null;

  // El huso del perfil sigue al del navegador: con él se agenda y se avisa.
  useSyncTimeZone(allowed);

  useEffect(() => {
    if (!hydrated) return;
    if (!onboardingCompleted || token === null) {
      saveEntryPath(window.location.pathname);
      // Guard client-only: la sesión vive en localStorage (zustand);
      // el server no la conoce, un redirect SSR no puede evaluar este guard.
      // react-doctor-disable-next-line react-doctor/nextjs-no-client-side-redirect
      router.replace("/onboarding");
    } else clearEntryPath();
  }, [hydrated, onboardingCompleted, token, router]);

  // Mientras valida (y en el HTML del servidor, que no conoce la sesión): con el
  // diseño nuevo, el marco vacío; con el de siempre, el «Cargando…».
  if (!allowed) return FEATURES.newDesign ? <FrameSkeleton /> : <LegacyLoading />;

  // Diseño nuevo detrás del interruptor: apagado, la cáscara de siempre intacta.
  return FEATURES.newDesign ? <FrameShell>{children}</FrameShell> : <AppShell>{children}</AppShell>;
}
