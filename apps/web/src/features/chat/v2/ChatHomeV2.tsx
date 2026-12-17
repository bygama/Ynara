"use client";

import { AUTO_MODE } from "@ynara/shared-schemas";
import { Waves } from "@/components/kit/Textures";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useNewChatMode } from "../autoMode";
import { useStartChat } from "../useStartChat";
import { ChatHead } from "./ChatHead";
import { ChatLayout } from "./ChatLayout";
import { ChatSlots } from "./ChatSlots";
import { ChatStart } from "./ChatStart";
import { Composer } from "./Composer";
import { ModeControl } from "./ModeControl";
import { useFirstChat } from "./useFirstChat";

/**
 * La tab Chat en el diseño nuevo (`/chat`): el inicio con el compositor abajo.
 * No guarda nada hasta el primer mensaje: escribir o tocar una sugerencia abre la
 * conversación y la manda (`useStartChat`), así el historial no junta charlas
 * vacías. El modo se elige en el compositor (Auto, si el backend lo ofrece);
 * una sugerencia sale con el suyo, salvo en Auto. La primera vez (sin charlas
 * en el dispositivo ni en la cuenta), Ynara saluda (`useFirstChat`).
 */
export function ChatHomeV2() {
  const startChat = useStartChat();
  const newChatMode = useNewChatMode();
  const activeMode = useActiveMode();
  const firstChat = useFirstChat();

  return (
    <>
      <ChatLayout
        head={<ChatHead />}
        dock={
          <Composer
            onSend={(text) => startChat(newChatMode, text, { send: true })}
            modeControl={<ModeControl />}
            showAiNotice
          />
        }
      >
        <div className="y-chat-scroll" data-lenis-prevent>
          <ChatStart
            mode={activeMode}
            firstChat={firstChat}
            onSuggestion={(s) =>
              startChat(newChatMode === AUTO_MODE ? AUTO_MODE : s.mode, s.text, { send: true })
            }
          />
          <Waves floor />
        </div>
      </ChatLayout>
      <ChatSlots />
    </>
  );
}
