"use client";

import { useQueries } from "@tanstack/react-query";
import { fetchMemoryRef, presentDetail } from "@ynara/core/features/memory";
import { qk } from "@ynara/core/query-keys";
import type { MemoryRef } from "@ynara/shared-schemas";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BREAKPOINTS } from "@/components/frame/breakpoints";
import { FrameSlot } from "@/components/frame/FrameSlot";
import { type FanCard, FanCards } from "@/components/kit/FanCards";
import { StackCards } from "@/components/kit/StackCards";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useChatStore } from "../store";
import { refHref } from "./MemoryRefs";
import { recentConversations } from "./recents";

/** Cuántos recuerdos de la charla entran en el abanico. */
const FAN_MAX = 4;

/** Corta un recuerdo largo en una palabra entera, para la carta. */
function short(text: string): string {
  return text.length > 64 ? `${text.slice(0, 62).replace(/\s+\S*$/, "")}…` : text;
}

/**
 * Los huecos del marco en el Chat (DESIGN.md §8, demo `chat.js → fillSlots`):
 *
 *  - **Pila:** las charlas recientes, con la abierta adelante («Estás acá»).
 *  - **Abanico:** los recuerdos que Ynara tuvo a mano en esta charla. Su texto
 *    se pide solo con la columna derecha a la vista (≥ 1320 px) y queda en la
 *    caché en memoria, como al desplegar «Tenía a mano N recuerdos».
 *  - **Rincón:** ninguno; el compositor ocupa ese lugar.
 *
 * Nada de esto es imprescindible: abajo de 1320 px está en el inicio y en el
 * historial.
 */
export function ChatSlots({ sessionId }: { sessionId?: string }) {
  const router = useRouter();
  const sessions = useChatStore((s) => s.sessions);
  const messages = useChatStore((s) => s.messages);
  const [now] = useState(() => Date.now());
  const side = useMediaQuery(BREAKPOINTS.side);

  const recents = recentConversations(sessions, messages, now);
  const active = sessionId ? recents.find((c) => c.id === sessionId) : undefined;
  const list = [...(active ? [active] : []), ...recents.filter((c) => c !== active)].slice(0, 3);
  const stackKey = `chat:${active?.id ?? "inicio"}`;

  // Primero los de la última respuesta y, en cada una, en el orden en que vienen: los hechos
  // y los momentos más parecidos a lo que se habló van adelante.
  const refs = new Map<string, MemoryRef>();
  for (const m of [...(sessionId ? (messages[sessionId] ?? []) : [])].reverse()) {
    for (const r of m.memoryRefs ?? []) {
      const key = `${r.layer}:${r.ref}`;
      if (!refs.has(key)) refs.set(key, r);
    }
  }
  const wanted = [...refs.values()].slice(0, FAN_MAX);
  // Las costumbres no se piden solas: su referencia es la `key` (texto de la
  // persona) y viajaría en la ruta del pedido. Van sin texto; el texto se pide
  // solo si la persona abre «Tenía a mano N recuerdos».
  const found = useQueries({
    queries: wanted.map((r) => ({
      queryKey: qk.memory.ref(r.layer, r.ref),
      queryFn: () => fetchMemoryRef(r.layer, r.ref),
      enabled: side && r.layer !== "procedural",
      staleTime: 60_000,
    })),
  });
  const loading = found.some((query) => query.isLoading);
  const cards: FanCard[] = [];
  wanted.forEach((r, i) => {
    if (r.layer === "procedural") {
      cards.push({
        id: `${r.layer}:${r.ref}`,
        title: "Una costumbre tuya",
        sub: "Está en tu memoria",
        onClick: () => router.push(refHref(r)),
      });
      return;
    }
    const data = found[i]?.data;
    if (data?.status !== "found") return;
    // La carta está a la vista sin que nadie la abra: lo sensible va sin su texto.
    const sensitive = "is_sensitive" in data.item && data.item.is_sensitive;
    cards.push({
      id: `${r.layer}:${r.ref}`,
      title: sensitive ? "Un momento" : short(presentDetail(r.layer, data.item).quote),
      sub: sensitive ? "Sensible" : r.layer === "semantic" ? "Un hecho" : "Un momento",
      onClick: () => router.push(refHref(r)),
    });
  });

  return (
    <>
      <FrameSlot name="corner">{null}</FrameSlot>
      {/* Sin charlas o sin recuerdos, el hueco queda con el ejemplo del marco («Para
          empezar», «Atajos»): la columna nunca está vacía. */}
      {list.length > 0 ? (
        <FrameSlot name="stack">
          {/* `key`: la pila guarda su orden al montarse y suma al final lo nuevo;
              con otra charla activa se rearma, con ella adelante («Estás acá»). */}
          <StackCards
            key={stackKey}
            memoryKey={stackKey}
            label="Charlas recientes"
            cards={list.map((c) => ({
              id: c.id,
              meta: c.sub,
              tabMeta: c.when,
              title: c.title,
              sub: c === active ? "Estás acá" : c.count === 1 ? "1 mensaje" : `${c.count} mensajes`,
              onClick: () =>
                c === active
                  ? document
                      .querySelector<HTMLTextAreaElement>(".y-chat-composer textarea")
                      ?.focus()
                  : router.push(`/chat/${c.id}`),
            }))}
          />
        </FrameSlot>
      ) : null}
      {cards.length > 0 ? (
        <FrameSlot name="fan">
          <FanCards
            title="Recuerdos de esta charla"
            action={{
              label: "Ver la memoria",
              icon: "memoria",
              onClick: () => router.push("/memoria"),
            }}
            cards={cards}
          />
        </FrameSlot>
      ) : loading ? (
        // Con recuerdos en camino, el hueco espera: el ejemplo no aparece para irse enseguida.
        <FrameSlot name="fan">{null}</FrameSlot>
      ) : null}
    </>
  );
}
