"use client";

import Link from "next/link";
import { useState } from "react";
import { RailActions } from "@/components/frame/RailActions";
import { KitIcon } from "@/components/kit/KitIcon";
import { useMe } from "@/features/profile/api";
import { useAccountPreferences } from "@/features/profile/useAccountPreferences";
import { HistorySheet } from "./HistorySheet";

type Props = {
  /** El título de la charla abierta; sin charla (o vacía), la cabecera no dice nada. */
  title?: string | null;
  /** La conversación abierta, si hay. */
  sessionId?: string;
};

/**
 * La cabecera del Chat (demo `chat.js → chat-head`): el título de la charla en
 * tinta suave, leer las respuestas en voz alta (el mismo ajuste que en «Vos»), el
 * historial y «Nueva conversación». El modo no se repite: está en el compositor. El título es el `h1` de la pantalla solo cuando hay charla; en
 * el inicio, el `h1` es «¿De qué hablamos?» (o el saludo de Ynara, la primera vez).
 */
export function ChatHead({ title, sessionId }: Props) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const me = useMe();
  const prefs = useAccountPreferences(me.data?.preferences);
  const reading = prefs.value.speak_replies;
  return (
    <>
      {title ? (
        <h1 className="y-chat-title" title={title}>
          {title}
        </h1>
      ) : (
        <span className="y-chat-title" aria-hidden />
      )}
      {/* Un interruptor (`aria-pressed`): el nombre no cambia, el estado lo dice el
          lector y el ícono (tachado si no lee), que entra con fundido al cambiar.
          Solo con charla, como «Nueva conversación»: en el inicio no hay respuestas
          que leer y un parlante tachado solo se leía como «sin sonido». Hasta que
          llega la cuenta, quieto. */}
      {title ? (
        <button
          type="button"
          className="y-icon-btn"
          aria-label="Leer las respuestas en voz alta"
          title="Leer las respuestas en voz alta"
          aria-pressed={reading}
          disabled={!me.data}
          onClick={() => prefs.set("speak_replies", !reading)}
        >
          <KitIcon
            key={reading ? "on" : "off"}
            name={reading ? "parlante" : "parlanteoff"}
            className="y-icon-in"
          />
        </button>
      ) : null}
      {/* El historial y «Nueva conversación» van en el riel desde 900 px (`RailActions`);
          acá quedan para el celular y para el marco bajo (`.y-chat-in-rail`). */}
      <button
        type="button"
        className="y-icon-btn y-chat-in-rail"
        aria-label="Conversaciones"
        title="Conversaciones"
        aria-haspopup="dialog"
        onClick={() => setHistoryOpen(true)}
      >
        <KitIcon name="historial" />
      </button>
      {title ? (
        <Link
          href="/chat"
          className="y-icon-btn y-chat-in-rail"
          aria-label="Nueva conversación"
          title="Nueva conversación"
          data-new-conversation=""
        >
          <KitIcon name="nuevo" />
        </Link>
      ) : null}
      <RailActions
        actions={[
          // Solo en el inicio del chat (sin sesión) ya estás en una conversación nueva:
          // una guardada que carga también llega sin título.
          {
            id: "nueva",
            label: "Nueva conversación",
            icon: "nuevo",
            href: "/chat",
            current: !sessionId,
          },
          {
            id: "historial",
            label: "Conversaciones",
            icon: "historial",
            dialog: true,
            onClick: () => setHistoryOpen(true),
          },
        ]}
      />
      <HistorySheet
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        currentId={sessionId}
      />
    </>
  );
}
