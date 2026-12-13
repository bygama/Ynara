"use client";

import { useQuery } from "@tanstack/react-query";
import { MemoryListSchema } from "@ynara/shared-schemas";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { type MemNode, toNodes } from "./net";

/**
 * La lista agrupada de `GET /v1/memory`, aplanada a nodos de la red. Comparte la
 * cache de `qk.memory.all()` con `useMemoryTimeline` (core): misma clave y mismo
 * dato crudo (`MemoryList`); lo propio va en `select`. Hace falta acá porque la
 * red necesita la charla de origen, lo sensible y la retención, que el timeline
 * descarta. (Cuando core sume `useMemoryList()`, esto pasa a usarlo.)
 */
export function useMemoryNodes() {
  return useQuery({
    queryKey: qk.memory.all(),
    queryFn: async () => MemoryListSchema.parse(await api.get<unknown>("/v1/memory")),
    select: (list): MemNode[] => toNodes(list),
  });
}
