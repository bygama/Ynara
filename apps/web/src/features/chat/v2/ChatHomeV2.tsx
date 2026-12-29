"use client";

import { AUTO_MODE } from "@ynara/shared-schemas";
import { useState } from "react";
import { Waves } from "@/components/kit/Textures";
import { useActiveMode } from "@/hooks/useActiveMode";
import { useActiveModeStore } from "@/stores/mode";
import { useUserStore } from "@/stores/user";
import { useNewChatMode } from "../autoMode";
import { ShortcutsSheet } from "../components/ShortcutsSheet";
import { homeDraftKey } from "../drafts";
import { useChatShortcuts } from "../useChatShortcuts";
import { useStartChat } from "../useStartChat";
import { ChatHead } from "./ChatHead";
import { ChatLayout } from "./ChatLayout";
import { ChatSlots } from "./ChatSlots";
import { ChatStart } from "./ChatStart";
import { COMPOSER_LABEL, Composer, type ComposerFill } from "./Composer";
import { ModeControl } from "./ModeControl";
import type { ChatSuggestion } from "./suggestions";
import { useFirstChat } from "./useFirstChat";

/**
 * La tab Chat en el diseño nuevo (`/chat`): el inicio con el compositor abajo.
 * No guarda nada hasta el primer mensaje: escribir o tocar una sugerencia abre la
 * conversación y la manda (`useStartChat`), así el historial no junta charlas
 * vacías. El modo se elige en el compositor (Auto, si el backend lo ofrece);
 * una sugerencia sale con el suyo, salvo en Auto; la que agenda completa el campo en
 * vez de mandarse. Lo escrito y no mandado queda como borrador. La primera vez (sin charlas
 * en el dispositivo ni en la cuenta), Ynara saluda (`useFirstChat`).
 */
export function ChatHomeV2() {
  const startChat = useStartChat();
  const newChatMode = useNewChatMode();
  const activeMode = useActiveMode();
  const firstChat = useFirstChat();
  const setActiveMode = useActiveModeStore((s) => s.setMode);
  const userId = useUserStore((s) => s.userId);
  const [fill, setFill] = useState<ComposerFill | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const focusComposer = () =>
    document
      .querySelector<HTMLTextAreaElement>(`textarea[aria-label="${COMPOSER_LABEL}"]`)
      ?.focus();
  useChatShortcuts({
    focus: focusComposer,
    sheet: () => setShortcutsOpen(true),
    // Acá ya se está en una charla nueva, y no hay respuesta que copiar ni detener.
    new: focusComposer,
    copy: () => {},
    stop: () => false,
  });

  const pickSuggestion = (suggestion: ChatSuggestion) => {
    const auto = newChatMode === AUTO_MODE;
    if (suggestion.writes) {
      // El modo se ve en el compositor, como si lo hubiera elegido ahí.
      if (!auto) setActiveMode(suggestion.mode);
      setFill({ text: suggestion.text });
      return;
    }
    startChat(auto ? AUTO_MODE : suggestion.mode, suggestion.text, { send: true });
  };

  return (
    <>
      <ChatLayout
        head={<ChatHead onShortcuts={() => setShortcutsOpen(true)} />}
        dock={
          <Composer
            draftKey={homeDraftKey(userId)}
            fill={fill}
            onSend={(text) => startChat(newChatMode, text, { send: true })}
            modeControl={<ModeControl />}
            showAiNotice
          />
        }
      >
        <div className="y-chat-scroll" data-lenis-prevent>
          <ChatStart mode={activeMode} firstChat={firstChat} onSuggestion={pickSuggestion} />
          <Waves floor />
        </div>
      </ChatLayout>
      <ShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ChatSlots />
    </>
  );
}
