"use client";

import Link from "next/link";
import { useState } from "react";
import { RailActions } from "@/components/frame/RailActions";
import { KitIcon } from "@/components/kit/KitIcon";
import { Tooltip } from "@/components/kit/Tooltip";
import { useIsApple } from "@/components/sidebar/useSidebarShortcuts";
import { useMe } from "@/features/profile/api";
import { useAccountPreferences } from "@/features/profile/useAccountPreferences";
import { keyCaps, NEW_CHAT_COMBO, SHEET_COMBO } from "../shortcuts";
import { HistorySheet } from "./HistorySheet";
import { ShareSheet } from "./ShareSheet";

type Props = {
  /** El título de la charla abierta; sin charla (o vacía), la cabecera no dice nada. */
  title?: string | null;
  /** La conversación abierta, si hay. */
  sessionId?: string;
  /** Abre la hoja de atajos de teclado (con un mouse o un trackpad a mano). */
  onShortcuts?: () => void;
};

/**
 * La cabecera del Chat (demo `chat.js → chat-head`): el título de la charla en
 * tinta suave, leer las respuestas en voz alta (el mismo ajuste que en «Vos»),
 * compartirla, los atajos de teclado, el historial y «Nueva charla». El modo no se
 * repite: está en el compositor. El título es el `h1` de la pantalla solo cuando hay
 * charla; en el inicio, el `h1` es «¿De qué hablamos?» (o el saludo de Ynara, la primera vez).
 */
export function ChatHead({ title, sessionId, onShortcuts }: Props) {
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const me = useMe();
  const prefs = useAccountPreferences(me.data?.preferences);
  const reading = prefs.value.speak_replies;
  const apple = useIsApple();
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
          Solo con charla, como «Nueva charla»: en el inicio no hay respuestas
          que leer y un parlante tachado solo se leía como «sin sonido». Hasta que
          llega la cuenta, quieto. */}
      {title ? (
        <Tooltip text="Leer las respuestas en voz alta" side="bottom">
          <button
            type="button"
            className="y-icon-btn"
            aria-label="Leer las respuestas en voz alta"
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
        </Tooltip>
      ) : null}
      {title && sessionId ? (
        <Tooltip text="Compartir o descargar la charla" side="bottom">
          <button
            type="button"
            className="y-icon-btn"
            aria-label="Compartir o descargar la charla"
            aria-haspopup="dialog"
            onClick={() => setShareOpen(true)}
          >
            <KitIcon name="descargar" />
          </button>
        </Tooltip>
      ) : null}
      {onShortcuts ? (
        <Tooltip
          text="Atajos de teclado"
          shortcut={keyCaps(SHEET_COMBO, apple).join(" ")}
          side="bottom"
        >
          <button
            type="button"
            className="y-icon-btn y-chat-keys"
            aria-label="Atajos de teclado"
            aria-haspopup="dialog"
            onClick={onShortcuts}
          >
            <KitIcon name="teclado" />
          </button>
        </Tooltip>
      ) : null}
      {/* El historial y «Nueva charla» van en el riel desde 900 px (`RailActions`);
          acá quedan para el celular y para el marco bajo (`.y-chat-in-rail`). */}
      <Tooltip text="Charlas" side="bottom">
        <button
          type="button"
          className="y-icon-btn y-chat-in-rail"
          aria-label="Charlas"
          aria-haspopup="dialog"
          onClick={() => setHistoryOpen(true)}
        >
          <KitIcon name="historial" />
        </button>
      </Tooltip>
      {title ? (
        <Tooltip
          text="Nueva charla"
          shortcut={keyCaps(NEW_CHAT_COMBO, apple).join(" ")}
          side="bottom"
        >
          <Link
            href="/chat"
            className="y-icon-btn y-chat-in-rail"
            aria-label="Nueva charla"
            data-new-conversation=""
          >
            <KitIcon name="nuevo" />
          </Link>
        </Tooltip>
      ) : null}
      <RailActions
        actions={[
          // Solo en el inicio del chat (sin sesión) ya estás en una charla nueva:
          // una guardada que carga también llega sin título.
          {
            id: "nueva",
            label: "Nueva charla",
            icon: "nuevo",
            href: "/chat",
            current: !sessionId,
            shortcut: keyCaps(NEW_CHAT_COMBO, apple).join(" "),
          },
          {
            id: "historial",
            label: "Charlas",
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
      {sessionId ? (
        <ShareSheet open={shareOpen} onClose={() => setShareOpen(false)} sessionId={sessionId} />
      ) : null}
    </>
  );
}
