"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/components/kit/ToastStack";
import { PUSH_DENIED_TEXT, PUSH_DISMISSED_TEXT } from "./copy";
import type { PushState } from "./state";
import { usePush } from "./usePush";

/**
 * Lo que recuerda el empujón en este dispositivo: `closed` (ya se contestó o se dijo
 * «Ahora no») o `since:<ms>` (desde cuándo se muestra).
 */
export const NUDGE_KEY = "ynara.push.nudge";
/** Sin respuesta, el empujón se cae solo a los tres días. */
export const NUDGE_TTL_MS = 3 * 24 * 60 * 60 * 1000;

/** Si el empujón ya terminó en este dispositivo, y desde cuándo se muestra. */
export function readNudge(
  raw: string | null,
  now: number,
): { closed: boolean; since: number | null } {
  if (raw === "closed" || raw === "1") return { closed: true, since: null };
  const since = raw?.startsWith("since:") ? Number(raw.slice(6)) : Number.NaN;
  if (!Number.isFinite(since)) return { closed: false, since: null };
  return { closed: now - since >= NUDGE_TTL_MS, since };
}

function load(): string | null {
  try {
    return window.localStorage.getItem(NUDGE_KEY);
  } catch {
    return null;
  }
}

function save(value: string): void {
  try {
    window.localStorage.setItem(NUDGE_KEY, value);
  } catch {
    // Sin almacenamiento, vuelve a aparecer la próxima vez: no es grave.
  }
}

/**
 * Si conviene ofrecer los avisos: el navegador puede, nunca se pidió el permiso, el
 * servidor tiene claves (el estado es `off`, no `unavailable`), hay algo por delante y
 * el empujón no terminó.
 */
export function shouldNudge(input: {
  state: PushState;
  permission: NotificationPermission | null;
  upcoming: boolean;
  closed: boolean;
}): boolean {
  return input.state === "off" && input.permission === "default" && input.upcoming && !input.closed;
}

/**
 * El empujón de los avisos en el «Ahora» de Hoy. `show`: va en lugar de la sugerencia
 * (una propuesta por vez, y esta sale una sola vez). `deciding`: todavía no se sabe si
 * va; el «Ahora» espera, así no aparece una sugerencia que enseguida se cambia.
 *
 * `accept` prende los avisos ahí mismo: hay que llamarlo directo desde el gesto (el
 * permiso se pide antes de cualquier `await`). Cualquier respuesta (prendidos,
 * bloqueados o el pedido cerrado sin contestar) lo cierra para siempre; sin respuesta,
 * se cae a los tres días. `onClosed` corre cuando se va, para mover el foco.
 */
export function usePushNudge(upcoming: boolean, onClosed?: () => void) {
  const toast = useToast();
  const [closed, setClosed] = useState(() => readNudge(load(), Date.now()).closed);
  const enabled = upcoming && !closed;
  const push = usePush({ enabled });
  const show = shouldNudge({ state: push.state, permission: push.permission, upcoming, closed });
  const deciding =
    enabled &&
    push.state === "loading" &&
    (push.permission === null || push.permission === "default");

  // La primera vez que se muestra empieza a correr el plazo de tres días.
  useEffect(() => {
    if (show && readNudge(load(), Date.now()).since === null) save(`since:${Date.now()}`);
  }, [show]);

  function close() {
    save("closed");
    setClosed(true);
    onClosed?.();
  }

  async function accept() {
    const result = await push.toggle(true);
    if (result === "busy") return;
    if (result === "error") {
      toast("No pude prender los avisos. Probá de nuevo.", { variant: "error" });
      return;
    }
    if (result === "on") toast("Listo, te aviso a la hora.");
    else if (result === "denied") toast(PUSH_DENIED_TEXT);
    else if (result === "dismissed") toast(PUSH_DISMISSED_TEXT);
    close();
  }

  return { show, deciding, busy: push.pending !== null, accept, dismiss: close };
}

/**
 * La propuesta, con la forma de una sugerencia del «Ahora»: la pregunta y dos salidas.
 * «Prender avisos» pide el permiso en el mismo toque; «Ahora no» la saca.
 */
export function PushNudge({
  busy,
  onAccept,
  onDismiss,
}: {
  busy: boolean;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <>
      <p className="y-hoy-now-title">¿Te aviso a la hora?</p>
      <div className="y-hoy-acts">
        <button
          type="button"
          className="y-link-btn"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onAccept();
          }}
        >
          Prender avisos
        </button>
        <button type="button" className="y-link-btn y-hoy-quiet" onClick={onDismiss}>
          Ahora no
        </button>
      </div>
    </>
  );
}
