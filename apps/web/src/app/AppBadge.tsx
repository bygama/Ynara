"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@ynara/shared-schemas";
import { useEffect } from "react";
import { splitTasks } from "@/features/today/nuevo/tasks";
import { qk } from "@/lib/queryKeys";
import { useUserStore } from "@/stores/user";

/** Cuántos pendientes de hoy (y vencidos) quedan sin hacer. */
export function pendingToday(tasks: readonly Task[], now: Date): number {
  return splitTasks(tasks, now).today.filter((t) => t.task.status === "pending").length;
}

/**
 * El número de pendientes en el ícono de la app instalada, donde el navegador lo permite.
 * Lee lo que Hoy ya trajo: no pide nada. Al cerrar la sesión o cambiar de cuenta se borra: el
 * ícono queda a la vista de quien use el dispositivo.
 */
export function AppBadge(): null {
  const client = useQueryClient();
  useEffect(() => {
    if (!("setAppBadge" in navigator)) return;
    let shown: number | null = null;
    const show = (count: number) => {
      if (count === shown) return;
      shown = count;
      const done = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge();
      done.catch(() => undefined);
    };
    const update = () => {
      if (useUserStore.getState().token === null) {
        show(0);
        return;
      }
      const tasks = client.getQueryData<Task[]>(qk.today.tasks());
      if (tasks) show(pendingToday(tasks, new Date()));
    };
    update();
    const [domain, list] = qk.today.tasks();
    const offCache = client.getQueryCache().subscribe(({ query }) => {
      if (query.queryKey[0] === domain && query.queryKey[1] === list) update();
    });
    const offUser = useUserStore.subscribe((now, before) => {
      // Lo que hay en la caché todavía es de la cuenta anterior.
      if (now.userId !== before.userId) show(0);
      else update();
    });
    return () => {
      offCache();
      offUser();
    };
  }, [client]);
  return null;
}
