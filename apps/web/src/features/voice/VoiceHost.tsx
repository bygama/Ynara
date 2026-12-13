"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Lo que el marco nuevo le pasa a la voz (`components/frame/FrameShell`): la
 * monta siempre y la abre desde la muesca (escritorio) o el diamante de la barra
 * (celular), o desde `useFrameActions().openVoice()` en cualquier pantalla.
 */
export type VoiceHostProps = {
  open: boolean;
  onClose: () => void;
  /** El diamante desde el que crece la pantalla de voz (`.y-diamond-core` adentro). */
  origin: HTMLElement | null;
};

/**
 * Punto de entrada de la voz en el marco nuevo. Lo reemplaza el PR 5 (Chat y
 * Voz) con la pantalla de marca que crece desde la muesca: el marco ya la monta
 * y le pasa `open`, `onClose` y `origin`, así que el PR 5 solo toca este archivo.
 *
 * Mientras tanto, abrir la voz lleva al Chat, donde está el botón de voz de
 * siempre (solo por `/v1/voice/*`).
 */
export function VoiceHost({ open, onClose }: VoiceHostProps) {
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    router.push("/chat");
    onClose();
  }, [open, onClose, router]);
  return null;
}
