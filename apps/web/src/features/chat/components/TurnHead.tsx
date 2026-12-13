"use client";

import {
  RECORD_MIN_WORK_MS,
  STEP_HOLD_MS,
  stepRow,
  stepsSummary,
  stepVerb,
  THINKING_VERB,
  type TurnActivity,
  type TurnStep,
} from "@ynara/core/features/chat";
import { Icon } from "@ynara/ui";
import { useEffect, useId, useState } from "react";
import { YnaraDiamond } from "@/components/kit/YnaraDiamond";
import type { ModeId } from "@/components/ui/modes";
import { YnaraOrb } from "@/components/ui/YnaraOrb";
import { FEATURES } from "@/lib/features";
import { recordSeconds, type TurnState, useShownTurnState } from "../useTurnPresence";

/**
 * La cabecera del turno (port de la `CabezaDelTurno` de Orbe): arriba de la
 * respuesta, una línea —el diamante de 20 px y lo que hace Ynara ahora—.
 * «Pensando» mientras piensa, el verbo de la tool mientras corre una
 * («Agendando», `stepVerb`) y «Escribiendo» mientras llega el texto. Un turno
 * con tools va y viene: si el modelo escribe algo antes de una tool (el prompt
 * le pide que no), ese texto se retira (`discard`, ADR-040) y la cabecera
 * vuelve a «Pensando» y a «Agendando».
 *
 * Lo único que se mueve es el diamante, que late mientras piensa o corre una
 * tool. El verbo cambia con un fundido (transición, no keyframe: un cambio que
 * llega a mitad de camino lo retoma) y no hay reloj en vivo: el tiempo se dice
 * una vez, al terminar.
 *
 * La línea está en el layout desde el envío y no se cierra: al terminar se
 * vuelve el registro en el mismo lugar —el diamante quieto y «Pensó 2,4 s ·
 * Agendó 1» (todo lo que no escribió, en todas las vueltas, y lo que hizo)—,
 * así la respuesta no salta mientras se lee. El registro sale de lo que guarda
 * la respuesta (`workMs`, `steps`), así dice lo mismo en vivo y al volver a
 * abrir la conversación, y solo aparece si el turno trabajó de verdad: pasos,
 * razonamiento o 200 ms sin escribir. Si hay pasos o razonamiento, es un botón
 * con «›» que los despliega (los pasos, aunque el razonamiento esté apagado).
 *
 * a11y: no es una región viva (la lista tiene una sola, que dice que Ynara
 * piensa y después la respuesta). El registro con razonamiento es un
 * disclosure: botón con `aria-expanded` + `aria-controls`, y la región
 * plegada queda `hidden` (fuera del layout y de los lectores).
 */
type Props = {
  modeId: ModeId;
  /** El turno sigue: el stream abierto o el texto todavía revelándose. */
  running: boolean;
  /** Lo que hace Ynara ahora; se lee solo mientras el turno sigue. */
  activity: TurnActivity;
  /** Razonamiento para desplegar; `null` si no hay o el toggle está apagado. */
  reasoning: string | null;
  /** Las tools que corrió el turno, en orden (persistido). */
  steps?: readonly TurnStep[] | undefined;
  /** Cuánto trabajó sin escribir, en ms (persistido; se suma al cerrar el stream). */
  workMs?: number | undefined;
  /**
   * La respuesta terminó en error: lo que hizo no se cuenta en la línea (no se
   * sabe si quedó hecho); se despliega igual.
   */
  failed?: boolean;
};

/**
 * La línea del registro, o `null` si el turno no trabajó (una respuesta
 * directa no dice nada): «Pensó 2,4 s · Agendó 1». En una respuesta que
 * falló no hay cuentas: solo el tiempo, o «Lo que hizo» para desplegar.
 */
export function recordText(
  workMs: number,
  steps: readonly TurnStep[],
  hasReasoning: boolean,
  failed = false,
): string | null {
  const parts = workMs >= RECORD_MIN_WORK_MS ? [`Pensó ${recordSeconds(workMs)}`] : [];
  if (failed) {
    if (parts.length > 0) return parts.join(" · ");
    if (steps.length > 0) return "Lo que hizo";
    return hasReasoning ? "Cómo lo pensé" : null;
  }
  parts.push(...stepsSummary(steps));
  if (parts.length > 0) return parts.join(" · ");
  // Solo miró (o corrió algo fuera del catálogo): un paso se nombra, varios se cuentan.
  const [only] = steps;
  if (only !== undefined && steps.length === 1) return stepRow(only);
  if (steps.length > 1) return `Hizo ${steps.length} pasos`;
  return hasReasoning ? "Cómo lo pensé" : null;
}

/** Lo que dice la cabecera: el turno ahora, o —terminado— su registro. */
type Said = { kind: "live"; verb: string; writing: boolean } | { kind: "record"; text: string };

/**
 * El lugar de 20 px: el diamante, que late solo mientras Ynara piensa o corre
 * una tool (al escribir ya se mueven las palabras) y queda quieto en el registro.
 */
function Mark({ said, modeId }: { said: Said; modeId: ModeId }) {
  const thinking = said.kind === "live" && !said.writing;
  // Diseño nuevo: el diamante con estados (DESIGN.md §9.1), «pensando» mientras
  // piensa o corre una tool y quieto («rest») en el registro.
  if (FEATURES.newDesign) {
    return (
      <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
        <YnaraDiamond size={20} state={thinking ? "thinking" : "rest"} />
      </span>
    );
  }
  return (
    <span className="relative inline-flex size-5 shrink-0 items-center justify-center transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] starting:opacity-0">
      <YnaraOrb size={20} modeId={modeId} thinking={thinking} />
    </span>
  );
}

/**
 * Las palabras: el verbo o las del registro. Cada texto nuevo entra con un
 * fundido de opacidad desde `@starting-style`: una transición, así un cambio
 * que llega a mitad de la entrada la retoma en vez de reiniciarla.
 */
function Words({ said }: { said: Said }) {
  const text = said.kind === "record" ? said.text : said.verb;
  return (
    <span
      key={text}
      className="min-w-0 truncate transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] starting:opacity-0"
    >
      {text}
    </span>
  );
}

/**
 * El estado crudo de la cabecera según lo que hace Ynara. Una tool que no está
 * en el catálogo, o una que terminó hace más de `STEP_HOLD_MS` sin que el
 * modelo siga, es pensar: el mismo estado, no uno nuevo que diga lo mismo.
 */
function stateOf(activity: TurnActivity, since: number, held: boolean): TurnState {
  if (activity.kind === "writing") return { key: "writing", verb: "Escribiendo", since };
  if (activity.kind === "step" && held) {
    const verb = stepVerb(activity.tool);
    if (verb !== null) return { key: "step", verb, since };
  }
  return { key: "thinking", verb: THINKING_VERB, since };
}

/**
 * Si la tool sigue en la cabecera: mientras corre, y una que terminó hasta
 * `STEP_HOLD_MS` desde que arrancó. Cuando vence, re-dibuja.
 */
function useStepHeld(activity: TurnActivity): boolean {
  const until = activity.kind === "step" && activity.done ? activity.at + STEP_HOLD_MS : null;
  const [expired, setExpired] = useState<number | null>(null);
  useEffect(() => {
    if (until === null) return undefined;
    const timer = setTimeout(() => setExpired(until), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  return activity.kind === "step" && (until === null || (expired !== until && Date.now() < until));
}

export function TurnHead({
  modeId,
  running,
  activity,
  reasoning,
  steps = [],
  workMs = 0,
  failed = false,
}: Props) {
  // El turno se vio empezar: solo esa cabecera dice lo que pasa en vivo. Un
  // turno que se dibuja ya terminado (el historial) solo puede tener registro.
  const [live] = useState(running);
  const [since] = useState(() => (running ? performance.now() : null));
  const held = useStepHeld(activity);

  const raw: TurnState | null =
    live && running && since !== null ? stateOf(activity, since, held) : null;
  const shown = useShownTurnState(raw);

  const regionId = useId();
  const [open, setOpen] = useState(false);
  const hasReasoning = reasoning !== null && reasoning.length > 0;
  const record = running ? null : recordText(workMs, steps, hasReasoning, failed);
  const unfolds = !running && (steps.length > 0 || hasReasoning);

  let said: Said | null = null;
  if (running) {
    if (live && shown !== null)
      said = { kind: "live", verb: shown.verb, writing: shown.key === "writing" };
  } else if (record !== null) said = { kind: "record", text: record };

  if (!live && record === null) return null;

  return (
    <div data-testid="turn-head">
      {/* La línea reserva su alto desde el envío y no se cierra al terminar:
          lo que cambia adentro es opacidad, nunca el layout de la respuesta. */}
      <div className="mb-2 flex h-8 min-w-0 items-center gap-2 text-body-sm text-[var(--color-ink-soft)]">
        {said !== null ? (
          <>
            <Mark said={said} modeId={modeId} />
            {unfolds && said.kind === "record" ? (
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                aria-controls={regionId}
                // 32 px a la vista y 44 de toque: el pseudo-elemento se
                // mete 6 px arriba y abajo. El relleno de los costados aleja
                // el anillo de foco del texto; el margen negativo deja el
                // texto donde estaba (4 px del lado del diamante, que está cerca).
                className="relative -mr-2 -ml-1 inline-flex h-8 min-w-0 max-w-full touch-manipulation items-center gap-2 rounded-[var(--radius-pill)] pr-2 pl-1 text-left transition-[color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:text-[var(--color-ink)] active:scale-[0.96] active:duration-[var(--duration-instant)]"
              >
                <Words said={said} />
                <span
                  aria-hidden
                  className="inline-flex shrink-0 text-[var(--color-ink-soft)] transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]"
                  style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }}
                >
                  <Icon name="chevron" size={14} />
                </span>
              </button>
            ) : (
              <Words said={said} />
            )}
          </>
        ) : null}
      </div>

      {unfolds ? (
        // Plegado, fuera del layout (`hidden`); abierto, ocupa su alto de una
        // vez y solo funde la opacidad desde `@starting-style`: la respuesta
        // de abajo baja una sola vez, no se desliza cuadro por cuadro.
        <div
          id={regionId}
          hidden={!open}
          className="transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] starting:opacity-0"
        >
          {steps.length > 0 ? (
            <ul className="mb-2 flex flex-col gap-1 pl-7 text-body-sm text-[var(--color-ink-soft)]">
              {steps.map((step, i) => (
                // Los pasos no se reordenan ni se borran: el índice es estable.
                // biome-ignore lint/suspicious/noArrayIndexKey: lista fija del turno
                <li key={i}>{stepRow(step)}</li>
              ))}
            </ul>
          ) : null}
          {/* Texto plano: el razonamiento no se interpreta como markdown. Sin
              caja: va sangrado como los pasos, en tinta suave, y se corta en
              la medida de la prosa como la respuesta. */}
          {hasReasoning ? (
            <p className="mb-2 max-w-[var(--measure-prose)] whitespace-pre-wrap pl-7 text-body-sm text-[var(--color-ink-soft)]">
              {reasoning}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
