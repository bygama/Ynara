"use client";

import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { cn } from "@/lib/cn";

export type ToastAction = { label: string; run: () => void };
export type ToastOptions = {
  /** Una acción en el aviso («Deshacer»): el aviso dura más y muestra su filete de tiempo. */
  action?: ToastAction;
  /** `error` se anuncia de inmediato (`role="alert"`). */
  variant?: "info" | "error";
  /**
   * Se llama una sola vez cuando el aviso deja de ofrecer su acción sin que nadie
   * la tocara: al vencer su tiempo (el reloj se pausa con el puntero encima o con
   * el foco del teclado adentro, así que no corre mientras está pausado) o cuando
   * un cuarto aviso lo saca de la pila. En los dos casos ya no se puede deshacer.
   *
   * NO se llama al tocar la acción, al cerrarlo con `close()` (quien cierra
   * decide), al desmontarse el `ToastProvider` ni fuera de él: quien dependa de
   * esto (un borrado diferido, por ejemplo) necesita su propio camino para esos
   * casos (salir de la pantalla, `pagehide`).
   *
   * Si lo desaloja un aviso nuevo, corre dentro de ese `toast()`, cuando el nuevo
   * ya está en la pila: un `toast()` adentro de `onExpire` cuenta con él y la pila
   * sigue en tres.
   */
  onExpire?: () => void;
};
export type ToastHandle = { close: () => void };
type ShowToast = (text: string, options?: ToastOptions) => ToastHandle;

type Item = {
  id: number;
  text: string;
  action?: ToastAction;
  variant: "info" | "error";
  onExpire?: () => void;
  life: number;
  out: boolean;
};

/** Cuántos avisos se ven a la vez; el cuarto saca al más viejo. */
export const TOAST_STACK = 3;
/** Vida de un aviso: con acción, más (hay que llegar a tocar «Deshacer»). */
export const TOAST_LIFE_MS = 3200;
export const TOAST_ACTION_LIFE_MS = 6000;
/** Lo que dura la salida antes de desmontarse. */
const EXIT_MS = 220;

/** Lo mínimo que le queda a un aviso al reanudarse después de una pausa. */
const RESUME_MIN_MS = 600;

/**
 * El reloj de un aviso: lo que le quedaba la última vez que arrancó o se pausó y,
 * si está corriendo, desde cuándo (`since`). Por id de aviso, en el provider.
 */
type Clock = { left: number; since: number | null };
type Clocks = Map<number, Clock>;

/** Lo que le queda ahora a un reloj (corriendo o en pausa); sin reloj, la vida entera. */
function leftOf(clock: Clock | undefined, life: number): number {
  if (!clock) return life;
  return clock.since === null ? clock.left : clock.left - (Date.now() - clock.since);
}

const ToastContext = createContext<ShowToast | null>(null);

/**
 * Avisos del diseño nuevo. `toast("Listo, agendado.", { action: { label:
 * "Deshacer", run } })` devuelve `{ close }`. Fuera del `ToastProvider` (la app de
 * siempre) no hace nada.
 */
export function useToast(): ShowToast {
  const show = useContext(ToastContext);
  return show ?? noop;
}
const noop: ShowToast = () => ({ close: () => {} });

/**
 * `true` si hay un `ToastProvider` arriba (el marco del diseño nuevo). Para quien
 * depende de `onExpire` y necesita saber si va a llegar.
 */
export function useHasToastProvider(): boolean {
  return useContext(ToastContext) !== null;
}

/**
 * ¿El foco que llegó es de teclado? Solo ese pausa el aviso (el puntero ya pausa
 * con el hover); el que deja un clic en «Deshacer», no. Si el navegador no conoce
 * `:focus-visible`, pausa: mejor de más que de menos.
 */
export function isKeyboardFocus(target: Element): boolean {
  try {
    return target.matches(":focus-visible");
  } catch {
    return true;
  }
}

/** El `<dialog>` abierto de más arriba (la capa superior), o `null`. */
export function topDialog(): HTMLDialogElement | null {
  const open = document.querySelectorAll<HTMLDialogElement>("dialog[open]:not(.is-leaving)");
  return open.length ? (open[open.length - 1] ?? null) : null;
}

/**
 * Avisos apilados (demo `ui.js → toast`): entran con el resorte rápido desde
 * abajo, se apilan hasta tres (los de atrás, más chicos y `inert`) y, con
 * deshacer, un filete de tiempo se consume y se pausa con el puntero o el foco.
 * Con una hoja abierta se dibujan adentro de ella, para no quedar debajo de la
 * capa superior.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const seq = useRef(0);
  // Los avisos abiertos, en orden de llegada, al día en el acto (no espera a que
  // React pinte): un `close()` y un `toast()` seguidos en el mismo tick cuentan
  // bien la pila. Contarla sobre lo pintado desalojaba de más (el cerrado seguía
  // contando) o de menos (el recién llegado todavía no estaba).
  const open = useRef(new Map<number, Item>());
  // El tiempo que le queda a cada reloj, fuera de `ToastView`: cuando la capa
  // superior cambia, el portal se muda de contenedor y React remonta los avisos;
  // sin esto el reloj volvía a empezar.
  const clocks = useRef<Clocks>(new Map());
  // Los avisos que ya se cerraron (por lo que sea). Es la única puerta: el reloj,
  // la acción y `close()` pasan por acá, así un vencimiento y un toque en
  // «Deshacer» que caen antes de que React pinte no corren los dos. Los ids no se
  // reusan y no se sacan de acá: uno sacado al desmontar reabriría la puerta.
  const settled = useRef(new Set<number>());
  // Un solo mecanismo de anuncio: dos regiones vivas fijas (cortés para la
  // información, inmediata para los errores) con el texto del aviso recién
  // llegado. Los avisos dibujados no llevan rol propio.
  const [announce, setAnnounce] = useState<{
    info?: { id: number; text: string };
    error?: { id: number; text: string };
  }>({});

  // Sigue a la capa superior: si se abre o se cierra una hoja, el contenedor se muda.
  useEffect(() => {
    const update = () => setHost(topDialog() ?? document.body);
    update();
    // Solo el atributo `open` de los diálogos (abrir o cerrar una hoja).
    const observer = new MutationObserver((records) => {
      if (records.some((r) => r.target instanceof HTMLDialogElement)) update();
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, []);

  const close = useCallback((id: number) => {
    if (settled.current.has(id)) return;
    settled.current.add(id);
    open.current.delete(id);
    // El reloj se olvida ya: `ToastView` solo lo vuelve a escribir al pausarse, y
    // uno cerrado no se pausa. Se borra otra vez en el timeout de salida, por las
    // dudas.
    clocks.current.delete(id);
    setItems((list) => list.map((t) => (t.id === id ? { ...t, out: true } : t)));
    setAnnounce((a) => ({
      info: a.info?.id === id ? undefined : a.info,
      error: a.error?.id === id ? undefined : a.error,
    }));
    window.setTimeout(
      () => {
        clocks.current.delete(id);
        setItems((list) => list.filter((t) => t.id !== id));
      },
      reducedRef.current ? 0 : EXIT_MS,
    );
  }, []);

  /**
   * Venció el reloj o lo desalojó un aviso nuevo: cierra y, si nadie lo cerró
   * antes, avisa con `onExpire` (una vez: la puerta es `settled`).
   */
  const expire = useCallback(
    (id: number) => {
      if (settled.current.has(id)) return;
      const item = open.current.get(id);
      close(id);
      item?.onExpire?.();
    },
    [close],
  );

  /** Tocaron la acción: corre y cierra, salvo que el aviso ya se haya cerrado. */
  const runAction = useCallback(
    (id: number) => {
      if (settled.current.has(id)) return;
      const item = open.current.get(id);
      close(id);
      item?.action?.run();
    },
    [close],
  );

  const show = useCallback<ShowToast>(
    (text, options = {}) => {
      seq.current += 1;
      const id = seq.current;
      const item: Item = {
        id,
        text,
        action: options.action,
        variant: options.variant ?? "info",
        onExpire: options.onExpire,
        life: options.action ? TOAST_ACTION_LIFE_MS : TOAST_LIFE_MS,
        out: false,
      };
      // El que queda cuarto en la pila sale. Para quien lo mostró es lo mismo que
      // vencer (ya no se puede deshacer). Se copian los ids antes (`close` los va
      // sacando de `open`) y los `onExpire` corren al final, con el nuevo ya en la
      // pila: si uno de ellos llama a `toast()`, ese desaloja al que sigue. Si uno
      // tira, el error se reporta aparte y `show()` igual devuelve su handle.
      const ids = [...open.current.keys()];
      const evicted: Array<() => void> = [];
      for (const old of ids.slice(0, Math.max(0, ids.length - (TOAST_STACK - 1)))) {
        const onExpire = open.current.get(old)?.onExpire;
        close(old);
        if (onExpire) evicted.push(onExpire);
      }
      open.current.set(id, item);
      setItems((list) => [...list, item]);
      setAnnounce((a) =>
        item.variant === "error" ? { ...a, error: { id, text } } : { ...a, info: { id, text } },
      );
      for (const onExpire of evicted) {
        try {
          onExpire();
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });
        }
      }
      return { close: () => close(id) };
    },
    [close],
  );

  const live = items.filter((t) => !t.out);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {host
        ? createPortal(
            <>
              <p className="sr-only" role="status">
                {announce.info?.text ?? ""}
              </p>
              <p className="sr-only" role="alert">
                {announce.error?.text ?? ""}
              </p>
              <div className="y-toasts">
                {items.map((item) => {
                  const k = item.out ? 0 : live.length - 1 - live.indexOf(item);
                  return (
                    <ToastView
                      key={item.id}
                      item={item}
                      k={k}
                      clocks={clocks.current}
                      onAction={() => runAction(item.id)}
                      onExpire={() => expire(item.id)}
                    />
                  );
                })}
              </div>
            </>,
            host,
          )
        : null}
    </ToastContext.Provider>
  );
}

function ToastView({
  item,
  k,
  clocks,
  onAction,
  onExpire,
}: {
  item: Item;
  k: number;
  clocks: Clocks;
  onAction: () => void;
  onExpire: () => void;
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  // Pausa solo el de adelante: uno que pasa atrás (o sale) queda `inert` y puede
  // no recibir el `pointerleave` ni el `focusout`; si no, su reloj quedaría colgado.
  const held = (hover || focus) && k === 0 && !item.out;
  // El cleanup del reloj necesita saber si corre por una pausa (el render nuevo ya
  // dice `held`) o porque el aviso se desmonta o se muda (el último render no).
  const heldRef = useRef(held);
  heldRef.current = held;
  // Lo que ya consumió el filete si el aviso se remontó (el portal se mudó). Se
  // lee al pintar, antes de que el reloj viejo se corte: por eso el reloj guarda
  // desde cuándo corre.
  const [spent] = useState(() => Math.max(0, item.life - leftOf(clocks.get(item.id), item.life)));
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  // Al pasar atrás se olvida la pausa: si vuelve adelante, arranca corriendo.
  useEffect(() => {
    if (k > 0) {
      setHover(false);
      setFocus(false);
    }
  }, [k]);

  // El reloj corre mientras no hay puntero encima ni foco de teclado adentro; con
  // cualquiera de los dos, se detiene. Lo que le queda vive en el provider
  // (`clocks`). Solo una pausa lo detiene ahí, con un mínimo para reanudar; si el
  // aviso se muda (el portal cambia de contenedor), el reloj queda corriendo y la
  // instancia nueva sigue desde el mismo punto, sin regalar tiempo.
  useEffect(() => {
    if (held || item.out) return;
    const left = leftOf(clocks.get(item.id), item.life);
    const since = Date.now();
    clocks.set(item.id, { left, since });
    const timer = window.setTimeout(() => onExpireRef.current(), left);
    return () => {
      window.clearTimeout(timer);
      if (heldRef.current) {
        const rest = Math.max(RESUME_MIN_MS, left - (Date.now() - since));
        clocks.set(item.id, { left: rest, since: null });
      }
    };
  }, [held, item.out, item.id, item.life, clocks]);

  const isError = item.variant === "error";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: el aviso no es un control; escucha el puntero y el foco de su botón (que burbujea) solo para pausar el reloj.
    <div
      data-variant={item.variant}
      // Los de atrás y el que sale (en su animación de salida) no se tocan.
      inert={k > 0 || item.out}
      className={cn("y-toast", item.out && "is-out", held && "is-held", isError && "is-error")}
      style={{ "--k": k, "--life": `${item.life}ms` } as CSSProperties}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      // WCAG 2.2.1: con el foco del teclado adentro también se pausa. Pasar el foco
      // entre controles del mismo aviso no reanuda.
      onFocus={(e) => {
        if (isKeyboardFocus(e.target)) setFocus(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
      }}
    >
      <span>{item.text}</span>
      {item.action ? (
        <button type="button" onClick={onAction}>
          {item.action.label}
        </button>
      ) : null}
      {item.action ? (
        <i
          className="y-toast-life"
          aria-hidden
          style={spent > 0 ? { animationDelay: `-${spent}ms` } : undefined}
        />
      ) : null}
    </div>
  );
}
