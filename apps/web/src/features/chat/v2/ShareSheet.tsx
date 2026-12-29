"use client";

import { useState } from "react";
import { DragSheet } from "@/components/kit/DragSheet";
import { KitIcon } from "@/components/kit/KitIcon";
import { useToast } from "@/components/kit/ToastStack";
import { conversationTitle } from "../sessionTitle";
import { useChatStore } from "../store";
import { transcript } from "../transcript";

/** El archivo que se descarga: sin el título, que es texto de la persona. */
export const SHARE_FILENAME = "charla-con-ynara.txt";

function download(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = SHARE_FILENAME;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revocar en el mismo tick que el clic puede cortar la descarga en algún navegador.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

type Props = { open: boolean; onClose: () => void; sessionId: string };

/**
 * Compartir o descargar una charla: primero se ve entero el texto que va a salir. Lo manda
 * la hoja de compartir del sistema, a donde elija la persona, o queda en un archivo; Ynara
 * no lo manda a ningún lado.
 */
export function ShareSheet({ open, onClose, sessionId }: Props) {
  return (
    <DragSheet
      open={open}
      onClose={onClose}
      title="Compartir la charla"
      eyebrow="Esto es lo que sale"
      className="y-chat-share"
    >
      <Share sessionId={sessionId} />
    </DragSheet>
  );
}

function Share({ sessionId }: { sessionId: string }) {
  const toast = useToast();
  // La foto del momento en que se abrió: lo que se ve es lo que sale.
  const [text] = useState(() => {
    const { sessions, messages } = useChatStore.getState();
    const list = messages[sessionId] ?? [];
    return transcript(conversationTitle(sessions[sessionId] ?? {}, list) ?? "Charla", list);
  });
  const canShare = typeof navigator.share === "function";

  const share = async () => {
    try {
      await navigator.share({ text });
    } catch (error) {
      // La persona cerró la hoja del sistema: no falló nada.
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast("No pude compartirla. Probá descargarla.", { variant: "error" });
    }
  };

  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: una región que scrollea tiene que poder recibir foco (WCAG 2.1.1). */}
      <section className="y-chat-share-text" aria-label="Lo que sale" tabIndex={0}>
        {text}
      </section>
      <div className="y-chat-share-acts">
        {canShare ? (
          <button type="button" className="y-btn y-btn-primary" onClick={() => void share()}>
            Compartir
          </button>
        ) : null}
        <button
          type="button"
          className={canShare ? "y-btn y-btn-ghost" : "y-btn y-btn-primary"}
          onClick={() => {
            download(text);
            toast("La charla se descargó.");
          }}
        >
          <KitIcon name="descargar" size={18} />
          Descargar
        </button>
      </div>
    </>
  );
}
