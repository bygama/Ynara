"use client";

import { useCallback, useEffect, useRef } from "react";
import { clearDraft, saveDraft } from "./drafts";

/** Cuánto se deja asentar la escritura antes de guardar. */
export const DRAFT_SAVE_MS = 400;

/**
 * Guarda el borrador del campo de escritura de una conversación (`drafts.ts`)
 * mientras se escribe: `remember` en cada cambio (con un respiro de 400 ms) y
 * `forget` al mandar. Lo pendiente se escribe enseguida cuando la pestaña se
 * oculta o se va (`pagehide`, una recarga) y cuando el campo se desmonta (al
 * cambiar de conversación), así no se pierden las últimas teclas. Sin
 * `draftKey` no guarda nada.
 */
export function useComposerDraft(draftKey: string | undefined) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current !== null && draftKey) saveDraft(draftKey, pending.current);
    pending.current = null;
  }, [draftKey]);

  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
      flush();
    };
  }, [flush]);

  const remember = useCallback(
    (text: string) => {
      if (!draftKey) return;
      pending.current = text;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, DRAFT_SAVE_MS);
    },
    [draftKey, flush],
  );

  const forget = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    if (draftKey) clearDraft(draftKey);
  }, [draftKey]);

  return { remember, forget };
}
