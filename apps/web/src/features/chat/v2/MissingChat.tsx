"use client";

import { MAX_PERSISTED_SESSIONS } from "@ynara/core/features/chat";
import { ButtonLink } from "@/components/kit/Button";
import { ChatHead } from "./ChatHead";
import { ChatLayout } from "./ChatLayout";
import { ChatSlots } from "./ChatSlots";

/**
 * Una charla que no está en este dispositivo: se tuvo en otro o ya pasó el tope de las que
 * se guardan. Lo dice y ofrece salidas; el historial está arriba, como en todo el Chat.
 */
export function MissingChat() {
  return (
    <>
      <ChatLayout head={<ChatHead />} dock={null}>
        <div className="y-chat-scroll" data-lenis-prevent>
          <div className="y-chat-missing">
            <h1 className="y-title">Esta charla no está en este dispositivo.</h1>
            <p>
              Las charlas quedan en el dispositivo donde las tuviste. Si fue en otro, abrila ahí; si
              fue en este, puede ser vieja: acá se guardan las últimas {MAX_PERSISTED_SESSIONS}. Lo
              que Ynara recuerda de ella sigue en Memoria.
            </p>
            <ButtonLink href="/chat" variant="primary">
              Empezar otra charla
            </ButtonLink>
          </div>
        </div>
      </ChatLayout>
      <ChatSlots />
    </>
  );
}
