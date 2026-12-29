"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { qk } from "@/lib/queryKeys";
import type { RangeId } from "@/stores/range";
import { AdminPeopleOut } from "../people";

const PAGE = 50;

/** Las personas, de la que charló más recién a la que hace más. De a 50. */
export function usePeople(range: RangeId) {
  return useInfiniteQuery({
    queryKey: qk.admin.people(range),
    queryFn: async ({ pageParam }) =>
      AdminPeopleOut.parse(
        await api.get<unknown>(`/v1/admin/people?range=${range}&limit=${PAGE}&offset=${pageParam}`),
      ),
    initialPageParam: 0,
    // Cada pedido queda anotado en el backend: no se repite solo por volver a la pestaña.
    refetchOnWindowFocus: false,
    getNextPageParam: (last, pages) => {
      const seen = pages.reduce((sum, page) => sum + page.items.length, 0);
      return last.items.length > 0 && seen < last.total ? seen : undefined;
    },
  });
}
