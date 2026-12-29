"use client";

import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

/** Cuánto sostiene un dedo antes de que sea un toque largo. */
const HOLD_MS = 450;
/** Cuánto se puede correr el dedo y seguir sosteniendo. */
const DRIFT_PX = 10;
/** Cuánto queda a la vista lo que mostró un toque largo, si no se toca otra cosa. */
const STAY_MS = 4000;

/**
 * Un toque largo en pantallas táctiles. Las acciones de una pregunta del chat aparecen
 * al pasar o al enfocar; un dedo no tiene ninguna de las dos, así que sostener
 * 450 ms (o, con `revealOnTap`, un toque corto) las muestra por 4 s, o hasta
 * tocar fuera de `box`. Tocar adentro (una
 * de las acciones) vuelve a contar los 4 s. Un mouse o un lápiz nunca lo
 * disparan; un dedo que se corre o se levanta antes, tampoco.
 *
 * Mientras el dedo sostiene y mientras las acciones están a la vista, `quiet`
 * es `true`: el elemento apaga la selección de texto y el menú del sistema
 * (`select-none` y `-webkit-touch-callout: none`), así el toque largo muestra
 * las acciones y no la lupa ni la barra de copiar. El resto de la página
 * sigue seleccionando como siempre. `props` van en el elemento que recibe el
 * toque.
 */
export function useLongPress(
  box: RefObject<HTMLElement | null>,
  {
    revealOnTap = false,
  }: {
    /**
     * Un toque corto también muestra (las acciones de la pregunta): sin esto, solo el
     * toque largo. Un dedo que se corre (scrollear) nunca muestra nada.
     */
    revealOnTap?: boolean;
  } = {},
) {
  const [held, setHeld] = useState(false);
  const [pressing, setPressing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  // El último toque fue corto y en el lugar: el `click` que lo sigue muestra.
  const tapped = useRef(false);

  const release = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
    setPressing(false);
  };

  // Al desmontar, un toque a medio sostener no dispara nada.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    if (!held) return;
    let hide = setTimeout(() => setHeld(false), STAY_MS);
    const onPointerDown = (event: Event) => {
      if (event.target instanceof Node && box.current?.contains(event.target)) {
        clearTimeout(hide);
        hide = setTimeout(() => setHeld(false), STAY_MS);
        return;
      }
      setHeld(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      clearTimeout(hide);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [box, held]);

  const props = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      tapped.current = false;
      if (event.pointerType !== "touch") return;
      release();
      setPressing(true);
      origin.current = { x: event.clientX, y: event.clientY };
      timer.current = setTimeout(() => {
        timer.current = null;
        setHeld(true);
      }, HOLD_MS);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const from = origin.current;
      if (from === null) return;
      if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > DRIFT_PX) release();
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      // Un toque que se levanta antes de ser largo, sin haberse corrido: el timer sigue
      // armado (correrse lo desarma). No se muestra acá sino en el `click` que sigue: si
      // las acciones ya escucharan toques al calcularse ese clic, el mismo toque que las
      // muestra podría caer en «Editar».
      tapped.current = revealOnTap && event.pointerType === "touch" && timer.current !== null;
      release();
    },
    onClick: () => {
      if (!tapped.current) return;
      tapped.current = false;
      setHeld(true);
    },
    onPointerCancel: release,
    // El menú contextual de un toque largo (Android) tampoco sale.
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (pressing || held) event.preventDefault();
    },
  };

  return { held, quiet: pressing || held, props };
}
