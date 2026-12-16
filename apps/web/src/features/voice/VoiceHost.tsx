"use client";

import "./voice.css";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAnimatedDialog } from "@/components/kit/useAnimatedDialog";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";

// Se carga al abrir la voz: el marco no arrastra el chat ni la grabación hasta que hacen falta.
const VoiceScreen = lazy(() => import("./VoiceScreen").then((m) => ({ default: m.VoiceScreen })));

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
 * Tope de la llegada: si el `animationend` del viaje no llega (pestaña oculta),
 * la esfera aparece igual. Un poco más que `--d-smooth`.
 */
const ARRIVE_FALLBACK_MS = 700;

/** El núcleo del diamante de un elemento (o el elemento mismo, si no tiene diamante). */
function coreOf(el: Element | null): Element | null {
  return el?.querySelector(".y-diamond-core") ?? el;
}

/**
 * Pone en el diálogo cuánto tiene que viajar el diamante de la voz para salir de
 * `from` (o volver a él): `--ox`, `--oy` y `--os`. `false` si no se pudo medir.
 */
function measure(dialog: HTMLElement, from: Element | null): boolean {
  const core = dialog.querySelector(".y-voz-orb .y-diamond-core");
  if (!from?.isConnected || !core) return false;
  const a = from.getBoundingClientRect();
  const b = core.getBoundingClientRect();
  if (!a.width || !b.width) return false;
  dialog.style.setProperty(
    "--ox",
    `${(a.left + a.width / 2 - (b.left + b.width / 2)).toFixed(1)}px`,
  );
  dialog.style.setProperty(
    "--oy",
    `${(a.top + a.height / 2 - (b.top + b.height / 2)).toFixed(1)}px`,
  );
  dialog.style.setProperty("--os", Math.min(1, a.width / b.width).toFixed(3));
  return true;
}

/**
 * La voz del diseño nuevo (DESIGN.md §8, «Voz — la esfera»): una pantalla
 * completa sobre fondo liso, con una esfera en el tinte del modo. El diamante
 * viaja desde el que se tocó, la esfera aparece detrás al llegar, y al cerrar
 * la esfera se va y el diamante vuelve a su lugar. Adentro, `VoiceScreen` (la
 * toma, el turno y la lectura, solo por `/v1/voice/*`).
 *
 * Es un `<dialog>` modal: el foco queda adentro, Escape cierra (o, con una toma
 * en curso, la descarta sin mandarla) y el foco vuelve a quien la abrió.
 */
export function VoiceHost({ open, onClose, origin }: VoiceHostProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const { rendered, leaving } = useAnimatedDialog(dialogRef, panelRef, open);
  const reduced = useReducedMotion();
  // Escape con una toma en curso la descarta (`useVoice`), no cierra la pantalla.
  const listeningRef = useRef(false);

  // El contenido se carga al abrir (`lazy`): el viaje se mide cuando ya está.
  const [ready, setReady] = useState(false);

  // El diamante de origen se aparta mientras su copia está en la voz: recién
  // cuando la copia ya está montada (antes de pintar), así no hay un instante
  // sin ninguno de los dos mientras carga el contenido.
  useLayoutEffect(() => {
    if (!open || !ready) return;
    const src = origin?.querySelector(".y-diamond") ?? origin;
    src?.classList.add("y-voz-src");
  }, [open, ready, origin]);

  // El viaje del diamante. Corre con el diálogo ya abierto (`useAnimatedDialog`)
  // y el contenido montado, antes de pintar.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !ready || reduced) return undefined;
    if (open) {
      dialog.dataset.voz = measure(dialog, coreOf(origin)) ? "grow" : "fade";
      const orb = dialog.querySelector(".y-voz-orb .y-diamond");
      // Llegó: sin `data-voz`, la esfera aparece detrás y el diamante se aclara.
      const arrive = () => {
        delete dialog.dataset.voz;
        stop();
      };
      const onEnd = (event: Event) => {
        if (event.target === orb) arrive();
      };
      const timer = window.setTimeout(arrive, ARRIVE_FALLBACK_MS);
      const stop = () => {
        orb?.removeEventListener("animationend", onEnd);
        window.clearTimeout(timer);
      };
      orb?.addEventListener("animationend", onEnd);
      return stop;
    }
    // Al irse, vuelve a su origen (medido de nuevo: la pantalla pudo cambiar).
    if (dialog.open) {
      if (measure(dialog, coreOf(origin))) dialog.dataset.voz = "home";
      else delete dialog.dataset.voz;
    }
    return undefined;
  }, [open, ready, origin, reduced]);

  // Cuando terminó de salir, el diamante de origen vuelve a verse.
  useEffect(() => {
    if (rendered) return;
    setReady(false);
    const dialog = dialogRef.current;
    if (dialog) delete dialog.dataset.voz;
    const src = origin?.querySelector(".y-diamond") ?? origin;
    src?.classList.remove("y-voz-src");
  }, [rendered, origin]);

  return (
    <dialog
      ref={dialogRef}
      className={cn("y-voz", leaving && "is-leaving")}
      aria-label="Hablar con Ynara"
      onCancel={(event) => {
        event.preventDefault();
        if (listeningRef.current) return;
        onClose();
      }}
      // El navegador puede cerrar el diálogo solo (un segundo Escape sin gesto en
      // Chromium no pasa por `cancel`): React se entera, así la voz no queda abierta
      // por dentro y oculta, y se puede volver a abrir. Un `close` que llega con el
      // diálogo abierto es el de un cierre anterior (Chromium lo entrega en el
      // cuadro siguiente, y una pestaña oculta no pinta cuadros): no cierra nada.
      onClose={(event) => {
        if (open && !event.currentTarget.open) onClose();
      }}
    >
      <div ref={panelRef} className="y-voz-in">
        {rendered ? (
          <Suspense fallback={null}>
            <VoiceScreen
              active={open}
              onClose={onClose}
              onReady={() => setReady(true)}
              onListeningChange={(listening) => {
                listeningRef.current = listening;
              }}
            />
          </Suspense>
        ) : null}
      </div>
    </dialog>
  );
}
