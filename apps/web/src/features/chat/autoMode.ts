"use client";

import { useQuery } from "@tanstack/react-query";
import { getModes, isAutoModeEnabled } from "@ynara/core/features/modes";
import { AUTO_MODE, type ChatRequestMode } from "@ynara/shared-schemas";
import { useEffect } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useActiveMode } from "@/hooks/useActiveMode";
import { qk } from "@/lib/queryKeys";
import { useActiveModeStore } from "@/stores/mode";
import { syncHistory } from "./historySync";
import { useRefreshAfterTurns } from "./turnRefresh";

/**
 * Si el backend ofrece «Automático» (`auto_mode_enabled` de `GET /v1/modes`,
 * ADR-035 D7). `AutoModeFlag` lo actualiza cuando llega el catálogo; mientras
 * tanto vale el último que se supo (persistido), así los chips no cambian de
 * nombre ni de ancho en cada carga. La primera vez arranca apagado, y si el
 * pedido falla queda como estaba. Vive en un store (y no en un `useQuery` por
 * componente) para que lo lean el chat, Hoy y la barra lateral sin depender
 * del proveedor de TanStack Query.
 */
export const useAutoModeStore = create<{ enabled: boolean }>()(
  persist((): { enabled: boolean } => ({ enabled: false }), { name: "ynara.auto-mode" }),
);

/** El flag de «Automático»: `true` solo si el backend lo ofrece. */
export function useAutoModeEnabled(): boolean {
  return useAutoModeStore((s) => s.enabled);
}

/**
 * Lee el catálogo una vez por carga y deja el flag en `useAutoModeStore`. Es lo
 * único del chat que vive en toda la app (`Providers`): también refresca lo que
 * cambió cada turno, termine donde termine, y sigue lo que hacen las otras pestañas.
 */
export function AutoModeFlag(): null {
  useRefreshAfterTurns();
  useEffect(syncHistory, []);
  const { data } = useQuery({
    queryKey: qk.modes.catalog(),
    queryFn: getModes,
    staleTime: Number.POSITIVE_INFINITY,
    select: isAutoModeEnabled,
  });
  useEffect(() => {
    if (data !== undefined) useAutoModeStore.setState({ enabled: data });
  }, [data]);
  return null;
}

/**
 * Con qué modo arranca una conversación nueva: «Automático» si el backend lo
 * ofrece y la persona no eligió un modo; si no, el modo activo.
 */
export function useNewChatMode(): ChatRequestMode {
  const enabled = useAutoModeEnabled();
  const auto = useActiveModeStore((s) => s.auto);
  const activeMode = useActiveMode();
  return enabled && auto ? AUTO_MODE : activeMode;
}
