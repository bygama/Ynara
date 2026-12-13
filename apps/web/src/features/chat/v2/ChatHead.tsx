"use client";

import Link from "next/link";
import { useState } from "react";
import { KitIcon } from "@/components/kit/KitIcon";
import { HistorySheet } from "./HistorySheet";

type Props = {
  /** El título de la charla abierta; sin charla (o vacía), la cabecera no dice nada. */
  title?: string | null;
  /** La conversación abierta, si hay. */
  sessionId?: string;
};

/**
 * La cabecera del Chat (demo `chat.js → chat-head`): el título de la charla en
 * tinta suave, el historial y «Nueva conversación». El modo no se repite: está en
 * el compositor. El título es el `h1` de la pantalla solo cuando hay charla; en
 * el inicio, el `h1` es «¿De qué hablamos?».
 */
export function ChatHead({ title, sessionId }: Props) {
  const [historyOpen, setHistoryOpen] = useState(false);
  return (
    <>
      {title ? (
        <h1 className="y-chat-title" title={title}>
          {title}
        </h1>
      ) : (
        <span className="y-chat-title" aria-hidden />
      )}
      <button
        type="button"
        className="y-icon-btn"
        aria-label="Conversaciones"
        title="Conversaciones"
        aria-haspopup="dialog"
        onClick={() => setHistoryOpen(true)}
      >
        <KitIcon name="dialogo" />
      </button>
      {title ? (
        <Link
          href="/chat"
          className="y-icon-btn"
          aria-label="Nueva conversación"
          title="Nueva conversación"
          data-new-conversation=""
        >
          <KitIcon name="nuevo" />
        </Link>
      ) : null}
      <HistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        currentId={sessionId}
      />
    </>
  );
}
