"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { useAvisosStore } from "@/features/today/avisosStore";
import { useActiveModeStore } from "@/stores/mode";
import { useShowReasoningStore } from "@/stores/showReasoning";
import { useUserStore } from "@/stores/user";

/**
 * La cuenta puede cambiar sin pasar por la salida de esta pestaña: en otra se sale o entra
 * alguien más, y acá llega con la sesión. Nada de la anterior puede quedar: se vacía la caché
 * y, si ya hay otra cuenta adentro, la pantalla arranca de cero (lo escrito, las hojas
 * abiertas y los avisos de pedidos que quedaron a medias se van con ella).
 *
 * Los stores que se guardan en el navegador se releen y no se resetean: la otra pestaña ya los
 * dejó como van, y escribirlos desde acá pisaría lo de la cuenta nueva. Las charlas se ocupan
 * de las suyas.
 */
export function AccountScope({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [visit, setVisit] = useState(0);
  useEffect(
    () =>
      useUserStore.subscribe((now, before) => {
        if (before.userId === null || now.userId === before.userId) return;
        client.clear();
        useAvisosStore.getState().reset();
        void useActiveModeStore.persist.rehydrate();
        void useShowReasoningStore.persist.rehydrate();
        if (now.userId !== null) setVisit((n) => n + 1);
      }),
    [client],
  );
  return <Fragment key={visit}>{children}</Fragment>;
}
