"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import { AdminUsageOut, type AdminUsageOutT } from "../schemas";

/** Los períodos del selector de la pantalla, en días. */
export const USAGE_DAYS = [7, 30, 90] as const;
export type UsageDays = (typeof USAGE_DAYS)[number];

/**
 * Datos de `GET /v1/admin/usage?days=`. No usa el `range` global del topbar: el
 * endpoint cuenta días calendario y el rango global incluye 24h. Al cambiar de período
 * deja a la vista el anterior hasta que llega el nuevo.
 */
export function useUsage(days: UsageDays) {
  return useQuery<AdminUsageOutT>({
    queryKey: qk.admin.usage(days),
    queryFn: async () =>
      AdminUsageOut.parse(await api.get<unknown>(`/v1/admin/usage?days=${days}`)),
    placeholderData: keepPreviousData,
  });
}
