"use client";

import { type Ref, useEffect, useState } from "react";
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
 * Lo que se sabe de la propuesta para elegir qué va en el «Ahora»: `closed` (ya se
 * contestó, se dijo «Ahora no» o venció), `on` (los avisos ya llegan acá), `offer`
 * (este navegador puede y nunca se pidió el permiso), `na` (no se puede ofrecer:
 * sin soporte, bloqueados, con el permiso ya dado o sin claves en el servidor) o
 * `null` (todavía no se sabe).
 */
export type NudgeStatus = "closed" | "on" | "offer" | "na" | null;

/**
 * El empujón de los avisos en el «Ahora» de Hoy. `show`: va en lugar de la sugerencia
 * (una propuesta por vez, y esta sale una sola vez) cuando hay algo por delante.
 * `deciding`: todavía no se sabe si va; el «Ahora» espera, así no aparece una
 * sugerencia que enseguida se cambia. Con `firstUse` (los primeros pasos de una cuenta
 * nueva) también lee el dispositivo sin nada por delante: ahí la propuesta es uno de
 * los pasos y `status` dice en qué está.
 *
 * `accept` prende los avisos ahí mismo: hay que llamarlo directo desde el gesto (el
 * permiso se pide antes de cualquier `await`). Cualquier respuesta (prendidos,
 * bloqueados o el pedido cerrado sin contestar) lo cierra para siempre; sin respuesta,
 * se cae a los tres días desde que se vio (`useNudgeClock`). `onClosed` corre cuando
 * se va, para mover el foco.
 */
export function usePushNudge(
  upcoming: boolean,
  onClosed?: () => void,
  { firstUse = false }: { firstUse?: boolean } = {},
) {
  const toast = useToast();
  const [closed, setClosed] = useState(() => readNudge(load(), Date.now()).closed);
  const enabled = (upcoming || firstUse) && !closed;
  const push = usePush({ enabled });
  const offerable = shouldNudge({
    state: push.state,
    permission: push.permission,
    upcoming: true,
    closed,
  });
  const show = offerable && upcoming;
  const deciding =
    enabled &&
    push.state === "loading" &&
    (push.permission === null || push.permission === "default");
  const status: NudgeStatus = closed
    ? "closed"
    : push.state === "on"
      ? "on"
      : offerable
        ? "offer"
        : deciding || push.state === "loading"
          ? null
          : "na";

  function close() {
    save("closed");
    setClosed(true);
    onClosed?.();
  }

  /** `onText`: lo que dice el aviso si quedaron prendidos. */
  async function accept(onText = "Listo, te aviso a la hora.") {
    const result = await push.toggle(true);
    if (result === "busy") return;
    if (result === "error") {
      toast("No pude prender los avisos. Probá de nuevo.", { variant: "error" });
      return;
    }
    if (result === "on") toast(onText);
    else if (result === "denied") toast(PUSH_DENIED_TEXT);
    else if (result === "dismissed") toast(PUSH_DISMISSED_TEXT);
    close();
  }

  return { show, status, deciding, busy: push.pending !== null, accept, dismiss: close };
}

/**
 * El plazo de tres días corre desde la primera vez que la propuesta está a la vista,
 * no mientras espera detrás de otra: quien la dibuja dice cuándo se ve.
 */
export function useNudgeClock(visible: boolean): void {
  useEffect(() => {
    if (visible && readNudge(load(), Date.now()).since === null) save(`since:${Date.now()}`);
  }, [visible]);
}

/**
 * La propuesta, con la forma de una sugerencia del «Ahora»: la pregunta (o el paso, con
 * su porqué) y dos salidas. «Prender avisos» pide el permiso en el mismo toque; «Ahora
 * no» la saca. `titleRef`: el título recibe el foco cuando la propuesta anterior se va.
 */
export function PushNudge({
  busy,
  onAccept,
  onDismiss,
  title = "¿Te aviso a la hora?",
  why,
  titleRef,
}: {
  busy: boolean;
  onAccept: () => void;
  onDismiss: () => void;
  title?: string;
  why?: string;
  titleRef?: Ref<HTMLParagraphElement>;
}) {
  return (
    <>
      <p ref={titleRef} tabIndex={-1} className="y-hoy-now-title">
        {title}
      </p>
      {why ? (
        <p className="y-row-sub">
          <span className="y-hoy-why">Por qué:</span> {why}
        </p>
      ) : null}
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
