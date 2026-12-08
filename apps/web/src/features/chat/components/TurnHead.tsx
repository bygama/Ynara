"use client";

import { Icon } from "@ynara/ui";
import { useId, useState } from "react";
import type { ModeId } from "@/components/ui/modes";
import { TextShimmer } from "@/components/ui/TextShimmer";
import { YnaraOrb } from "@/components/ui/YnaraOrb";
import { cn } from "@/lib/cn";
import {
  recordSeconds,
  type TurnState,
  useLiveSeconds,
  useShownTurnState,
} from "../useTurnPresence";

/**
 * La cabecera del turno (port de la `CabezaDelTurno` de Orbe): arriba de la
 * respuesta, una línea —el diamante de 20 px, lo que hace Ynara ahora con un
 * brillo que pasa y los segundos desde el envío—. «Pensando» hasta el primer
 * token, «Escribiendo» mientras el texto se revela.
 *
 * La línea está en el layout desde el envío, así nada debajo se mueve cuando
 * sus palabras llegan 200 ms después. Al terminar, si hay razonamiento para
 * desplegar, se vuelve el registro en el mismo lugar —el diamante quieto,
 * «Pensó 2,4 s» y un «›» que despliega el razonamiento—; si no hay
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
  /** Ya llegó texto de la respuesta: el verbo pasa a «Escribiendo». */
  writing: boolean;
  /** Razonamiento para desplegar; `null` si no hay o el toggle está apagado. */
  reasoning: string | null;
};

/** Lo que dice la cabecera: el turno ahora, o —terminado con razonamiento— su registro. */
type Said =
  | { kind: "live"; verb: string; seconds: string | null; still: boolean }
  | { kind: "record"; text: string };

/**
 * El lugar de 20 px: el diamante, que late solo mientras Ynara piensa (al
 * escribir ya se mueven las palabras) y queda quieto en el registro. Sin reloj:
 * el tiempo ya lo dicen los segundos.
 */
function Mark({ said, modeId }: { said: Said; modeId: ModeId }) {
  const thinking = said.kind === "live" && !said.still && said.verb === "Pensando";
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

export function TurnHead({ modeId, running, writing, reasoning }: Props) {
  // El turno se vio empezar: solo esa cabecera dice lo que pasa en vivo. Un
  // turno que se dibuja ya terminado (el historial) solo puede tener registro.
  const [live] = useState(running);
  const [since] = useState(() => (running ? performance.now() : null));
  // Cuánto pensó: del envío al primer token. Se fija una vez, al llegar texto.
  const [thoughtMs, setThoughtMs] = useState<number | null>(null);
  if (since !== null && writing && thoughtMs === null) setThoughtMs(performance.now() - since);

  const raw: TurnState | null =
    live && running && since !== null
      ? writing
        ? { key: "writing", verb: "Escribiendo", since }
        : { key: "thinking", verb: "Pensando", since }
      : null;
  const shown = useShownTurnState(raw);
  const seconds = useLiveSeconds(shown?.since ?? null);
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
    said = { kind: "live", verb: shown.verb, seconds, still: !running };
  else if (!running && hasReasoning)
    said = {
      kind: "record",
      text: thoughtMs === null ? "Cómo lo pensé" : `Pensó ${recordSeconds(thoughtMs)}`,
    };

  if (!live && !hasReasoning) return null;
  // La línea queda abierta desde el envío; se cierra cuando ya no tiene nada que decir.
  const lineOpen = (live && running) || said !== null;
  const drawn: Said | null =
    said ??
    (lastVerb === null ? null : { kind: "live", verb: lastVerb, seconds: null, still: true });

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
