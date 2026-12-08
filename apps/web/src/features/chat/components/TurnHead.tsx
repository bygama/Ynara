"use client";

import {
  STEP_HOLD_MS,
  stepVerb,
  THINKING_VERB,
  type TurnActivity,
} from "@ynara/core/features/chat";
import { Icon } from "@ynara/ui";
import { useEffect, useId, useState } from "react";
import type { ModeId } from "@/components/ui/modes";
import { TextShimmer } from "@/components/ui/TextShimmer";
import { YnaraOrb } from "@/components/ui/YnaraOrb";
import { cn } from "@/lib/cn";
import {
  liveSeconds,
  recordSeconds,
  type TurnState,
  useLiveSeconds,
  useShownTurnState,
} from "../useTurnPresence";

/**
 * La cabecera del turno (port de la `CabezaDelTurno` de Orbe): arriba de la
 * respuesta, una línea —el diamante de 20 px, lo que hace Ynara ahora con un
 * brillo que pasa y los segundos que lleva trabajando—. «Pensando» mientras
 * piensa, el verbo de la tool mientras corre una («Agendando», `stepVerb`) y
 * «Escribiendo» mientras llega el texto. Un turno con tools va y viene: después
 * de escribir «Dale, lo agendo» vuelve a «Agendando» y a «Pensando». Los
 * segundos son los mismos que dice el registro: no cuentan mientras escribe, y
 * mientras escribe no se muestran.
 *
 * La línea está en el layout desde el envío, así nada debajo se mueve cuando
 * sus palabras llegan 200 ms después. Al terminar, si hay razonamiento para
 * desplegar, se vuelve el registro en el mismo lugar —el diamante quieto,
 * «Pensó 2,4 s» (todo lo que no escribió: pensar y correr tools, en todas las
 * vueltas) y un «›» que despliega el razonamiento—; si no hay
 * nada que desplegar, se cierra después de sostener sus palabras 500 ms.
 *
 * a11y: no es una región viva (la lista tiene una sola, que dice que Ynara
 * piensa y después la respuesta). Los segundos son `aria-hidden`. El registro
 * es un disclosure: botón con `aria-expanded` + `aria-controls`, y la región
 * colapsada se oculta a los lectores.
 */
type Props = {
  modeId: ModeId;
  /** El turno sigue: el stream abierto o el texto todavía revelándose. */
  running: boolean;
  /** Lo que hace Ynara ahora; se lee solo mientras el turno sigue. */
  activity: TurnActivity;
  /** Razonamiento para desplegar; `null` si no hay o el toggle está apagado. */
  reasoning: string | null;
};

/** Lo que dice la cabecera: el turno ahora, o —terminado con razonamiento— su registro. */
type Said =
  | { kind: "live"; verb: string; seconds: string | null; still: boolean; writing: boolean }
  | { kind: "record"; text: string };

/**
 * El lugar de 20 px: el diamante, que late solo mientras Ynara piensa o corre
 * una tool (al escribir ya se mueven las palabras) y queda quieto en el
 * registro. Sin reloj: el tiempo ya lo dicen los segundos.
 */
function Mark({ said, modeId }: { said: Said; modeId: ModeId }) {
  const thinking = said.kind === "live" && !said.still && !said.writing;
  return (
    <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <YnaraOrb size={20} modeId={modeId} thinking={thinking} />
    </span>
  );
}

/** Las palabras: el verbo, con brillo mientras es cierto, y los segundos; o las del registro. */
function Words({ said }: { said: Said }) {
  if (said.kind === "record") return <span className="min-w-0 truncate">{said.text}</span>;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span key={said.verb} className="anim-fade-in min-w-0 truncate">
        {said.still ? said.verb : <TextShimmer>{said.verb}</TextShimmer>}
      </span>
      {said.seconds !== null ? (
        <span aria-hidden className="shrink-0 tabular-nums">
          {said.seconds}
        </span>
      ) : null}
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

export function TurnHead({ modeId, running, activity, reasoning }: Props) {
  // El turno se vio empezar: solo esa cabecera dice lo que pasa en vivo. Un
  // turno que se dibuja ya terminado (el historial) solo puede tener registro.
  const [live] = useState(running);
  const [since] = useState(() => (running ? performance.now() : null));
  // Cuánto pensó: todo el tiempo del turno en que no escribía (pensar y correr
  // tools, en todas las vueltas del tool loop). `from` es desde cuándo piensa
  // ahora, o `null` si está escribiendo o ya terminó.
  const held = useStepHeld(activity);
  const working = live && running && activity.kind !== "writing";
  const [work, setWork] = useState<{ ms: number; from: number | null }>(() => ({
    ms: 0,
    from: working ? performance.now() : null,
  }));
  if (working && work.from === null) setWork({ ms: work.ms, from: performance.now() });
  else if (!working && work.from !== null)
    setWork({ ms: work.ms + performance.now() - work.from, from: null });

  const raw: TurnState | null =
    live && running && since !== null ? stateOf(activity, since, held) : null;
  const shown = useShownTurnState(raw);
  // Los segundos de trabajo: corren desde un envío corrido lo que duró escribir,
  // así siguen donde quedaron al volver a pensar y terminan en el «Pensó N s».
  const ticking = useLiveSeconds(work.from === null ? null : work.from - work.ms);
  const seconds = shown?.key === "writing" ? null : (ticking ?? liveSeconds(work.ms));
  // El último verbo mostrado: la línea que se cierra lo sigue dibujando mientras
  // se funde, en vez de quedar vacía de golpe.
  const [lastVerb, setLastVerb] = useState<string | null>(null);
  if (shown !== null && shown.verb !== lastVerb) setLastVerb(shown.verb);

  const regionId = useId();
  const [open, setOpen] = useState(false);
  const hasReasoning = reasoning !== null && reasoning.length > 0;

  let said: Said | null = null;
  // Un turno terminado no se mueve: las palabras que sostiene sus 500 ms quedan quietas.
  if (shown !== null && (running || !hasReasoning))
    said = {
      kind: "live",
      verb: shown.verb,
      seconds,
      still: !running,
      writing: shown.key === "writing",
    };
  else if (!running && hasReasoning)
    said = {
      kind: "record",
      text: work.ms > 0 ? `Pensó ${recordSeconds(work.ms)}` : "Cómo lo pensé",
    };

  if (!live && !hasReasoning) return null;
  // La línea queda abierta desde el envío; se cierra cuando ya no tiene nada que decir.
  const lineOpen = (live && running) || said !== null;
  const drawn: Said | null =
    said ??
    (lastVerb === null
      ? null
      : { kind: "live", verb: lastVerb, seconds: null, still: true, writing: false });

  return (
    <div data-testid="turn-head">
      {/* Grid-rows 0fr↔1fr: el cierre de una línea de alto conocido sin medir
          el DOM (el mismo recurso que el razonamiento). El recorte va solo
          cerrada, así el anillo de foco del botón no se corta. */}
      <div
        className="grid transition-[grid-template-rows] duration-[var(--duration-base)] ease-[var(--ease-out-soft)]"
        style={{ gridTemplateRows: lineOpen ? "1fr" : "0fr" }}
      >
        <div className={cn("min-h-0", !lineOpen && "overflow-hidden")}>
          {/* La salida se funde en el contenedor y la entrada en el contenido:
              el `both` de la entrada le ganaría a una opacidad en el mismo nodo. */}
          <div
            aria-hidden={!lineOpen || undefined}
            className={cn(
              "mb-2 flex h-8 min-w-0 items-center gap-2 text-body-sm text-[var(--color-ink-soft)] transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]",
              !lineOpen && "opacity-0",
            )}
          >
            {drawn !== null ? (
              <div className="anim-fade-in flex min-w-0 items-center gap-2">
                <Mark said={drawn} modeId={modeId} />
                {hasReasoning ? (
                  <button
                    type="button"
                    onClick={() => setOpen((v) => !v)}
                    aria-expanded={open}
                    aria-controls={regionId}
                    // 32 px a la vista y 44 de toque: el pseudo-elemento se
                    // mete 6 px arriba y abajo.
                    className="relative inline-flex h-8 min-w-0 max-w-full touch-manipulation items-center gap-2 rounded-[var(--radius-pill)] text-left transition-[color,scale] duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:text-[var(--color-ink)] active:scale-[0.96] active:duration-[var(--duration-instant)]"
                  >
                    <Words said={drawn} />
                    <span
                      aria-hidden
                      className="inline-flex shrink-0 text-[var(--color-ink-soft)] transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-soft)]"
                      style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }}
                    >
                      <Icon name="chevron" size={14} />
                    </span>
                  </button>
                ) : (
                  <Words said={drawn} />
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {hasReasoning ? (
        <div
          className="grid transition-[grid-template-rows] duration-[var(--duration-base)] ease-[var(--ease-out-soft)]"
          style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        >
          <div className="min-h-0 overflow-hidden">
            {/* Texto plano: el razonamiento no se interpreta como markdown. */}
            <p
              id={regionId}
              aria-hidden={!open}
              className="mb-2 whitespace-pre-wrap rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg-soft)] px-3 py-2 text-body-sm text-[var(--color-ink-soft)]"
            >
              {reasoning}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
