"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { qk } from "@ynara/core/query-keys";
import { useEffect } from "react";
import { type ChatUiMessage, useChatStore } from "./store";
import { writtenTools } from "./turnEffects";

/**
 * Lo que Ynara guarda en la memoria se escribe después del turno, en segundo
 * plano: un pedido inmediato puede traer lo de antes. Se vuelve a pedir una vez,
 * pasado este rato.
 */
export const MEMORY_SETTLE_MS = 10_000;

/** Lo que hay que volver a pedir cuando una tool escribió, por su dominio. */
function keysOf(tool: string): readonly (readonly unknown[])[] {
  // Las sugerencias y el resumen de Hoy salen de los eventos y de los pendientes.
  const today = [qk.today.suggestions(), qk.today.recap()];
  if (tool.startsWith("calendar.")) return [qk.agenda.all(), ...today];
  if (tool.startsWith("task.")) return [qk.today.tasks(), ...today];
  if (tool.startsWith("reminder.")) return [qk.reminders.all()];
  // La lista, los detalles, las referencias y las búsquedas de memoria.
  if (tool.startsWith("memory.")) return [["memory"]];
  return [];
}

/** Marca como viejo lo que cambiaron esas tools: lo que está a la vista se pide de nuevo. */
export function refreshAfter(client: QueryClient, tools: Iterable<string>): void {
  const keys = new Map<string, readonly unknown[]>();
  for (const tool of tools) for (const key of keysOf(tool)) keys.set(JSON.stringify(key), key);
  for (const queryKey of keys.values()) void client.invalidateQueries({ queryKey });
}

/** Las respuestas que acaban de cerrar: estaban llegando en `before` y ya no. */
function justClosed(
  before: Record<string, ChatUiMessage[]>,
  after: Record<string, ChatUiMessage[]>,
): ChatUiMessage[] {
  const closed: ChatUiMessage[] = [];
  for (const [sessionId, list] of Object.entries(before)) {
    const now = after[sessionId];
    if (now === list) continue;
    const last = list.at(-1);
    if (last?.role !== "assistant" || last.status !== "streaming") continue;
    const current = now?.find((m) => m.id === last.id);
    // Sin texto, una respuesta detenida o fallida se va del hilo: vale lo último que se supo.
    if (current?.status !== "streaming") closed.push(current ?? last);
  }
  return closed;
}

/**
 * Al cerrar un turno que cambió algo (agenda, pendientes, recordatorios,
 * memoria), lo refresca en toda la app. Mira el store y no la pantalla: el turno
 * puede terminar con la persona en otro lado. Se monta una vez, con la app.
 */
export function useRefreshAfterTurns(): void {
  const client = useQueryClient();
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const unsubscribe = useChatStore.subscribe((state, before) => {
      if (state.messages === before.messages) return;
      const tools = justClosed(before.messages, state.messages).flatMap(writtenTools);
      if (tools.length === 0) return;
      refreshAfter(client, tools);
      const memory = tools.filter((tool) => tool.startsWith("memory."));
      if (memory.length === 0) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        refreshAfter(client, memory);
      }, MEMORY_SETTLE_MS);
      timers.add(timer);
    });
    return () => {
      unsubscribe();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [client]);
}
