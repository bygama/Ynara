"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { useChatStore } from "../store";

/**
 * Si es la primera vez que la persona abre el Chat:
 * - `"first"`: no hay charlas en este dispositivo ni en la cuenta.
 * - `"returning"`: ya charló (acá o en otro dispositivo), o no se pudo saber.
 * - `"unknown"`: todavía se está preguntando a la cuenta.
 *
 * Las charlas viven en el dispositivo (`useChatStore`); una cuenta que charló en
 * otro lado tiene el dispositivo vacío, por eso, sin charlas locales, se mira el
 * `total` de `GET /v1/sessions`. Con charlas locales no se pregunta nada. Si la
 * cuenta tarda más de `FIRST_CHAT_WAIT_MS`, queda en `"returning"` (y no cambia
 * después): el inicio no espera en blanco ni salta tarde.
 */
export const FIRST_CHAT_WAIT_MS = 1500;

export type FirstChat = "first" | "returning" | "unknown";

export function useFirstChat(): FirstChat {
  // Una conversación que se abrió y no se usó no cuenta (como en «Seguir una conversación»).
  const chatted = useChatStore((s) =>
    Object.values(s.sessions).some((x) => (s.messages[x.id]?.length ?? 0) > 0),
  );
  const total = useQuery({
    queryKey: [...qk.sessions.all(), "total"],
    // En la caché, el `total` pelado (la clave es la misma que usa Hoy en su rama).
    queryFn: async (): Promise<number> => {
      const page = await api.get<{ total?: unknown }>("/v1/sessions?limit=1");
      if (typeof page.total !== "number" || page.total < 0) throw new Error("sessions total");
      return page.total;
    },
    enabled: !chatted,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const waiting = !chatted && total.isPending;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLate(true), FIRST_CHAT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  if (chatted || late) return "returning";
  if (total.data === 0) return "first";
  if (total.isPending) return "unknown";
  return "returning";
}
